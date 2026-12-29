/* HACK -- Cat21: the history of bitcoin is known without a price. */
import { describe, expect, it } from 'vitest';

import { btcAsset } from '@leather.io/constants';
import {
  type BitcoinTransaction,
  type MarketData,
  createMarketData,
  createMarketPair,
} from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { MarketDataService } from '../market/market-data.service';
import { BitcoinTransactionsService } from '../transactions/bitcoin-transactions.service';
import { ActivityService } from './activity.service';

const account = {
  id: { fingerprint: 'f', accountIndex: 0 },
  bitcoin: { nativeSegwitDescriptor: 'wpkh(...)', taprootDescriptor: 'tr(...)' },
};
const price = createMarketData(createMarketPair('BTC', 'USD'), createMoney(50_000_00, 'USD'));

function received(txid: string, time: number): BitcoinTransaction {
  return {
    txid,
    height: 840_000,
    time,
    vin: [],
    vout: [{ n: 0, address: 'bc1qmine', value: '40000', owned: true }],
  };
}

/** The history with the given reads, and how often the price was read. */
async function historyOf(
  getAccountTransactions: () => Promise<BitcoinTransaction[]>,
  readPrice: () => Promise<MarketData>
) {
  let priceReads = 0;
  const transactions = Object.assign(Object.create(BitcoinTransactionsService.prototype), {
    getAccountTransactions,
  });
  const market = Object.assign(Object.create(MarketDataService.prototype), {
    getMarketData: () => (priceReads++, readPrice()),
  });
  const unused = Object.create(null);
  const service = new ActivityService(unused, unused, transactions, market, unused, unused);
  const history = await service.getActivityByAsset(account, btcAsset);
  return { priceReads, values: history.map(item => 'value' in item && item.value) };
}

function twoCoins() {
  return Promise.resolve([received('a', 2), received('b', 1)]);
}
const crypto = createMoney(40_000, 'BTC');

describe('the history of bitcoin', () => {
  it('has the amounts in BTC and in dollars, from one read of the price', async () => {
    const { priceReads, values } = await historyOf(twoCoins, () => Promise.resolve(price));
    const value = { crypto, quote: createMoney(20_00, 'USD') };
    expect(values).toEqual([value, value]);
    expect(priceReads).toBe(1);
  });

  it('has the amounts in BTC alone, from one read of the price, when that read fails', async () => {
    const { priceReads, values } = await historyOf(twoCoins, () =>
      Promise.reject(new Error('ordpool prices: HTTP 503'))
    );
    expect(values).toStrictEqual([{ crypto }, { crypto }]);
    expect(priceReads).toBe(1);
  });

  it.todo('has the amounts in BTC, and reads no price');
  it.todo('has the amounts in BTC, and reads no price, when the price cannot be read');

  it('is not known when the transactions cannot be read', async () => {
    const history = historyOf(
      () => Promise.reject(new Error('txs: HTTP 503')),
      () => Promise.resolve(price)
    );
    await expect(history).rejects.toThrow('txs: HTTP 503');
  });
});
