import {
  type OwnedUtxo,
  createMarketData,
  createMarketPair,
  defaultNetworksKeyedById,
} from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import type { SettingsService } from '../infrastructure/settings/settings.service';
import { MarketDataService } from '../market/market-data.service';
import type { AccountRequest } from '../types/request.types';
import { UtxosService } from '../utxos/utxos.service';
import { BtcBalancesService } from './btc-balances.service';

/* HACK -- Cat21: the account's BTC balance comes from one sum. The quoted
   balance and the BTC-only balance agree for the same coins, and the BTC-only
   one needs no price, so a price outage leaves the BTC balance known. The
   coin and price services are stubbed as the service's collaborators. */

function utxo(value: number): OwnedUtxo {
  return {
    address: 'bc1qtest',
    path: "m/84'/0'/0'/0/0",
    keyOrigin: '00000000/84h/0h/0h/0/0',
    txid: 'aa'.repeat(32),
    value,
    vout: 0,
  };
}

// One coin per bucket, each value distinct, so every bucket's place in the sum shows.
const UTXOS = {
  confirmed: [utxo(100_000), utxo(20_000)],
  inbound: [utxo(3_000)],
  outbound: [utxo(400)],
  protected: [utxo(546)],
  dust: [utxo(50)],
  unspendable: [utxo(6_000)],
  available: [utxo(100_000)],
};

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
  it('sums the coins: total confirmed, protected and unspendable held back', async () => {
    const btc = await service(false).getBtcAccountBalanceWithoutQuote(request);
    expect(btc.totalBalance.amount.toNumber()).toBe(120_000);
    expect(btc.inboundBalance.amount.toNumber()).toBe(3_000);
    expect(btc.outboundBalance.amount.toNumber()).toBe(400);
    expect(btc.dustBalance.amount.toNumber()).toBe(50);
    expect(btc.unspendableBalance.amount.toNumber()).toBe(6_546);
    expect(btc.availableBalance.amount.toNumber()).toBe(120_000 - 6_546);
  });

  it('gives the quoted balance the same BTC sum as the BTC-only balance', async () => {
    const quoted = await service(false).getBtcAccountBalance(request);
    const btcOnly = await service(false).getBtcAccountBalanceWithoutQuote(request);
    expect(quoted.btc).toEqual(btcOnly);
  });

  // Each bucket at 100 000 USD per BTC, in cents: sats / 100 000 000 * 10 000 000 cents.
  it('quotes every bucket of the BTC balance at the price it read', async () => {
    const { quote } = await service(false).getBtcAccountBalance(request);
    expect(quote.totalBalance.amount.toNumber()).toBe(12_000);
    expect(quote.inboundBalance.amount.toNumber()).toBe(300);
    expect(quote.outboundBalance.amount.toNumber()).toBe(40);
    expect(quote.dustBalance.amount.toNumber()).toBe(5);
    expect(quote.unspendableBalance.amount.toNumber()).toBe(654.6);
    expect(quote.availableBalance.amount.toNumber()).toBe(12_000 - 654.6);
  });

  it('keeps the BTC-only balance known when the price read fails', async () => {
    const btc = await service(true).getBtcAccountBalanceWithoutQuote(request);
    expect(btc.availableBalance.amount.toNumber()).toBe(120_000 - 6_546);
    await expect(service(true).getBtcAccountBalance(request)).rejects.toThrow('prices: HTTP 503');
  });
});

describe('the available balance over the buckets getUtxoTotals builds', () => {
  it.todo('a held-back coin counts once: one protected coin of 1,234,567 sats gives available 0');
  it.todo('available is never negative for any mix of outbound, dust, cat-bearing and unchecked coins');
  it.todo('a cat-bearing coin lowers available by its value once, not twice');
});
