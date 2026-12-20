import {
  type OwnedUtxo,
  createMarketData,
  createMarketPair,
  defaultNetworksKeyedById,
} from '@leather.io/models';
import { createBaseCryptoAssetBalance, createMoney, createStxBalance } from '@leather.io/utils';

import type { CatProbeOutcome } from '../infrastructure/api/cat21-ord/fetch-cat-bearing-utxo-ids';
import type { SettingsService } from '../infrastructure/settings/settings.service';
import { MarketDataService } from '../market/market-data.service';
import type { AccountRequest } from '../types/request.types';
import { UtxosService } from '../utxos/utxos.service';
import { getUtxoTotals } from '../utxos/utxos.utils';
import { AccountBalancesService } from './account-balances.service';
import { BtcBalancesService } from './btc-balances.service';
import { Sip10BalancesService } from './sip10-balances.service';
import { StxBalancesService } from './stx-balances.service';

/* HACK -- Cat21: the account's available balance is known only when every
   coin that would count was checked by the cat probe. The coin buckets come
   from the real `getUtxoTotals`; the coin, price, STX and SIP-10 services are
   stubbed as the service's collaborators (the account has no Stacks address,
   so those halves are zero). */

function utxo(txid: string, value: number): OwnedUtxo {
  return {
    address: 'bc1qtest',
    path: "m/84'/0'/0'/0/0",
    keyOrigin: '00000000/84h/0h/0h/0/0',
    txid,
    value,
    vout: 0,
    height: 840_000,
  };
}

const plain = utxo('a'.repeat(64), 100_000);
const first = utxo('d'.repeat(64), 8_000);
const second = utxo('e'.repeat(64), 9_000);

const settingsService: SettingsService = {
  getSettings: () => ({
    network: defaultNetworksKeyedById.mainnet,
    quoteCurrency: 'USD',
    assetVisibility: {},
  }),
};

// 100 000 USD per BTC, in cents as `createMoney` takes USD.
const BTC_PRICE_USD_CENTS = 100_000_00;

function service(catProbe: CatProbeOutcome) {
  const utxosService: UtxosService = Object.create(UtxosService.prototype);
  vi.spyOn(utxosService, 'getAccountUtxos').mockResolvedValue(
    getUtxoTotals('00000000', [plain, first, second], [], catProbe)
  );
  const marketDataService: MarketDataService = Object.create(MarketDataService.prototype);
  vi.spyOn(marketDataService, 'getMarketData').mockResolvedValue(
    createMarketData(createMarketPair('BTC', 'USD'), createMoney(BTC_PRICE_USD_CENTS, 'USD'))
  );
  const stx: StxBalancesService = Object.create(StxBalancesService.prototype);
  vi.spyOn(stx, 'getStxAccountBalance').mockResolvedValue({
    stx: createStxBalance(createMoney(0, 'STX')),
    quote: createStxBalance(createMoney(0, 'USD')),
  });
  const sip10: Sip10BalancesService = Object.create(Sip10BalancesService.prototype);
  vi.spyOn(sip10, 'getSip10AccountBalance').mockResolvedValue({
    quote: createBaseCryptoAssetBalance(createMoney(0, 'USD')),
    sip10s: [],
  });
  const btc = new BtcBalancesService(settingsService, utxosService, marketDataService);
  return new AccountBalancesService(btc, stx, sip10);
}

const request: AccountRequest = { account: { id: { fingerprint: 'f', accountIndex: 0 } } };

function uncheckedId(coin: OwnedUtxo, cause: string) {
  return { id: { txid: coin.txid, vout: coin.vout }, cause };
}

describe('AccountBalancesService.getAvailableBalance', () => {
  it('known: the available sum when every coin was checked', async () => {
    const available = await service({ catBearing: [], unchecked: [] }).getAvailableBalance(request);
    // 117 000 sats at 100 000 USD per BTC: 11 700 cents.
    expect(available.state).toBe('known');
    if (available.state === 'known') expect(available.value.amount.toNumber()).toBe(11_700);
  });

  it('unchecked: the count and the causes while a coin could not be checked, never an amount', async () => {
    const available = await service({
      catBearing: [],
      unchecked: [
        uncheckedId(first, 'cat21-ord answered HTTP 503'),
        uncheckedId(second, 'cat21-ord answered HTTP 503'),
      ],
    }).getAvailableBalance(request);
    expect(available).toEqual({
      state: 'unchecked',
      uncheckedCount: 2,
      causes: ['cat21-ord answered HTTP 503'],
    });
  });

  it('unchecked: each different cause once, in coin order', async () => {
    const available = await service({
      catBearing: [],
      unchecked: [
        uncheckedId(first, 'cat21-ord did not answer'),
        uncheckedId(second, 'cat21-ord has not indexed this coin yet'),
      ],
    }).getAvailableBalance(request);
    expect(available).toEqual({
      state: 'unchecked',
      uncheckedCount: 2,
      causes: ['cat21-ord did not answer', 'cat21-ord has not indexed this coin yet'],
    });
  });

  it('a cat-bearing coin alone keeps the balance known, without the cat', async () => {
    const available = await service({
      catBearing: [{ txid: first.txid, vout: first.vout }],
      unchecked: [],
    }).getAvailableBalance(request);
    // 109 000 sats: 10 900 cents.
    expect(available.state).toBe('known');
    if (available.state === 'known') expect(available.value.amount.toNumber()).toBe(10_900);
  });
});
