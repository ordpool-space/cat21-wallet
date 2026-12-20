import {
  type BitcoinTransaction,
  type OwnedUtxo,
  createMarketData,
  createMarketPair,
  defaultNetworksKeyedById,
} from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import type { CatProbeOutcome } from '../infrastructure/api/cat21-ord/fetch-cat-bearing-utxo-ids';
import type { SettingsService } from '../infrastructure/settings/settings.service';
import { MarketDataService } from '../market/market-data.service';
import type { AccountRequest } from '../types/request.types';
import { UtxosService } from '../utxos/utxos.service';
import { getUtxoTotals, sumUtxoValues } from '../utxos/utxos.utils';
import { BtcBalancesService, sumAccountBtcBalance } from './btc-balances.service';

/* HACK -- Cat21: the account's BTC balance comes from one sum. The quoted
   balance and the BTC-only balance agree for the same coins, and the BTC-only
   one needs no price, so a price outage leaves the BTC balance known. The
   coin and price services are stubbed as the service's collaborators; the
   coin buckets they return are built by the real `getUtxoTotals`, so they
   have the shape the wallet reads, `protected` inside `unspendable`. */

const CONFIRMED_HEIGHT = 840_000;

/** A coin of the account; `pending` leaves out the height, as for an unconfirmed one. */
function utxo(txid: string, value: number, pending = false): OwnedUtxo {
  return {
    address: 'bc1qtest',
    path: "m/84'/0'/0'/0/0",
    keyOrigin: '00000000/84h/0h/0h/0/0',
    txid,
    value,
    vout: 0,
    ...(pending ? {} : { height: CONFIRMED_HEIGHT }),
  };
}

const plain = utxo('a'.repeat(64), 100_000);
const cat = utxo('c'.repeat(64), 20_000);
const unchecked = utxo('d'.repeat(64), 8_000);
const dust = utxo('e'.repeat(64), 50);
const inbound = utxo('f'.repeat(64), 3_000, true);
const uncheckedCause = 'cat21-ord answered HTTP 503';

/** A pending transaction spending one of the account's coins, 600 sats (above dust). */
const pendingSpend: BitcoinTransaction = {
  txid: '9'.repeat(64),
  vin: [
    {
      txid: 'b'.repeat(64),
      n: 0,
      value: '600',
      address: 'bc1qtest',
      owned: true,
      path: "m/84'/0'/0'/0/1",
    },
  ],
  vout: [],
};

const catProbe: CatProbeOutcome = {
  catBearing: [{ txid: cat.txid, vout: cat.vout }],
  unchecked: [{ id: { txid: unchecked.txid, vout: unchecked.vout }, cause: uncheckedCause }],
};

// One coin per bucket, each value distinct, so every bucket's place in the sum shows.
const UTXOS = getUtxoTotals(
  '00000000',
  [plain, cat, unchecked, dust, inbound],
  [pendingSpend],
  catProbe
);

// 100 000 USD per BTC, in cents as `createMoney` takes USD.
const BTC_PRICE_USD_CENTS = 100_000_00;

const settingsService: SettingsService = {
  getSettings: () => ({
    network: defaultNetworksKeyedById.mainnet,
    quoteCurrency: 'USD',
    assetVisibility: {},
  }),
};

function service(priceFails: boolean) {
  // Instances without their own collaborators; only the stubbed reads run.
  const utxosService: UtxosService = Object.create(UtxosService.prototype);
  vi.spyOn(utxosService, 'getAccountUtxos').mockResolvedValue(UTXOS);
  const marketDataService: MarketDataService = Object.create(MarketDataService.prototype);
  if (priceFails) {
    vi.spyOn(marketDataService, 'getMarketData').mockRejectedValue(new Error('prices: HTTP 503'));
  } else {
    vi.spyOn(marketDataService, 'getMarketData').mockResolvedValue(
      createMarketData(createMarketPair('BTC', 'USD'), createMoney(BTC_PRICE_USD_CENTS, 'USD'))
    );
  }
  return new BtcBalancesService(settingsService, utxosService, marketDataService);
}

const request: AccountRequest = { account: { id: { fingerprint: 'f', accountIndex: 0 } } };

describe(BtcBalancesService.name, () => {
  it('builds the fixture buckets as the wallet reads them', () => {
    expect(sumUtxoValues(UTXOS.confirmed).toNumber()).toBe(128_650);
    expect(UTXOS.protected.map(u => u.value)).toEqual([20_000, 8_000]);
    expect(sumUtxoValues(UTXOS.unspendable).toNumber()).toBe(600 + 50 + 20_000 + 8_000);
    expect(UTXOS.available).toEqual([plain]);
  });

  it('sums the coins: total confirmed, protected and unspendable held back', async () => {
    const { btc } = await service(false).getBtcAccountBalanceWithoutQuote(request);
    expect(btc.totalBalance.amount.toNumber()).toBe(128_650);
    expect(btc.inboundBalance.amount.toNumber()).toBe(3_000);
    expect(btc.outboundBalance.amount.toNumber()).toBe(600);
    expect(btc.dustBalance.amount.toNumber()).toBe(50);
    expect(btc.unspendableBalance.amount.toNumber()).toBe(28_650);
    expect(btc.availableBalance.amount.toNumber()).toBe(100_000);
  });

  it('gives the quoted balance the same BTC sum as the BTC-only balance', async () => {
    const quoted = await service(false).getBtcAccountBalance(request);
    const btcOnly = await service(false).getBtcAccountBalanceWithoutQuote(request);
    expect(quoted.btc).toEqual(btcOnly.btc);
  });

  it('carries the unchecked coins with the quoted balance', async () => {
    const quoted = await service(false).getBtcAccountBalance(request);
    expect(quoted.unchecked).toEqual([{ utxo: unchecked, cause: uncheckedCause }]);
  });

  // Each bucket at 100 000 USD per BTC, in cents: sats / 100 000 000 * 10 000 000 cents.
  it('quotes every bucket of the BTC balance at the price it read', async () => {
    const { quote } = await service(false).getBtcAccountBalance(request);
    expect(quote.totalBalance.amount.toNumber()).toBe(12_865);
    expect(quote.inboundBalance.amount.toNumber()).toBe(300);
    expect(quote.outboundBalance.amount.toNumber()).toBe(60);
    expect(quote.dustBalance.amount.toNumber()).toBe(5);
    expect(quote.unspendableBalance.amount.toNumber()).toBe(2_865);
    expect(quote.availableBalance.amount.toNumber()).toBe(10_000);
  });

  it('keeps the BTC-only balance known when the price read fails', async () => {
    const { btc } = await service(true).getBtcAccountBalanceWithoutQuote(request);
    expect(btc.availableBalance.amount.toNumber()).toBe(100_000);
    await expect(service(true).getBtcAccountBalance(request)).rejects.toThrow('prices: HTTP 503');
  });
});

describe('the available balance over the buckets getUtxoTotals builds', () => {
  const held = utxo('7'.repeat(64), 1_234_567);
  const heldId = { txid: held.txid, vout: held.vout };

  it('a held-back coin counts once: one protected coin of 1,234,567 sats gives available 0', () => {
    const asCat = sumAccountBtcBalance(
      getUtxoTotals('f', [held], [], { catBearing: [heldId], unchecked: [] })
    );
    const asUnchecked = sumAccountBtcBalance(
      getUtxoTotals('f', [held], [], {
        catBearing: [],
        unchecked: [{ id: heldId, cause: uncheckedCause }],
      })
    );
    for (const btc of [asCat, asUnchecked]) {
      expect(btc.totalBalance.amount.toNumber()).toBe(1_234_567);
      expect(btc.unspendableBalance.amount.toNumber()).toBe(1_234_567);
      expect(btc.availableBalance.amount.toNumber()).toBe(0);
    }
  });

  it('available is never negative for any mix of outbound, dust, cat-bearing and unchecked coins', () => {
    const kinds = [plain, cat, unchecked, dust, inbound];
    for (let mask = 0; mask < 2 ** (kinds.length + 1); mask += 1) {
      const coins = kinds.filter((_coin, index) => (mask & (1 << index)) !== 0);
      const txs = (mask & (1 << kinds.length)) !== 0 ? [pendingSpend] : [];
      const totals = getUtxoTotals('00000000', [...coins], txs, catProbe);
      const btc = sumAccountBtcBalance(totals);
      expect({ mask, available: btc.availableBalance.amount.toNumber() }).toEqual({
        mask,
        available: sumUtxoValues(totals.available).toNumber(),
      });
      expect(btc.availableBalance.amount.toNumber()).toBeGreaterThanOrEqual(0);
    }
  });

  it('a cat-bearing coin lowers available by its value once, not twice', () => {
    const withCat = sumAccountBtcBalance(
      getUtxoTotals('f', [plain, cat], [], {
        catBearing: [{ txid: cat.txid, vout: 0 }],
        unchecked: [],
      })
    );
    expect(withCat.totalBalance.amount.toNumber()).toBe(120_000);
    expect(withCat.availableBalance.amount.toNumber()).toBe(100_000);
  });
});

describe('the BTC-only balance and the unchecked coins', () => {
  it('carries the unchecked coins next to the balance', async () => {
    const { unchecked: held } = await service(true).getBtcAccountBalanceWithoutQuote(request);
    expect(held).toEqual([{ utxo: unchecked, cause: uncheckedCause }]);
  });
});
