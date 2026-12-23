import { btcAsset } from '@leather.io/constants';
import {
  type AccountAddresses,
  type BitcoinTransaction,
  createMarketData,
  createMarketPair,
} from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { MarketDataService } from '../market/market-data.service';
import { BitcoinTransactionsService } from '../transactions/bitcoin-transactions.service';
import { ActivityService } from './activity.service';

/* HACK -- Cat21: the BTC activity with and without a price read. The
   transactions and the price are stubbed as the service's collaborators. */

const account: AccountAddresses = {
  id: { fingerprint: 'f', accountIndex: 0 },
  bitcoin: {
    taprootDescriptor: 'tr(test)',
    nativeSegwitDescriptor: 'wpkh(test)',
    zeroIndexTaprootPayerAddress: 'bc1ptest',
    zeroIndexNativeSegwitPayerAddress: 'bc1qtest',
  },
};

function received(txid: string, value: string, time: number): BitcoinTransaction {
  return {
    txid,
    height: 840_000,
    time,
    vin: [],
    vout: [{ value, n: 0, address: 'bc1qtest', owned: true, path: "m/84'/0'/0'/0/0" }],
  };
}

const older = received('a'.repeat(64), '100000', 1_795_000_000);
const newer = received('b'.repeat(64), '20000', 1_795_800_000);

function service({ transactionsFail = false } = {}) {
  const transactions: BitcoinTransactionsService = Object.create(
    BitcoinTransactionsService.prototype
  );
  const read = vi.spyOn(transactions, 'getAccountTransactions');
  if (transactionsFail) read.mockRejectedValue(new Error('txs: HTTP 503'));
  else read.mockResolvedValue([older, newer]);
  const marketData: MarketDataService = Object.create(MarketDataService.prototype);
  const price = vi.spyOn(marketData, 'getMarketData');
  const activityService: ActivityService = Object.create(ActivityService.prototype);
  Object.assign(activityService, {
    bitcoinTransactionsService: transactions,
    marketDataService: marketData,
  });
  return { activityService, price };
}

describe('the BTC activity without a price read', () => {
  it.each(['getBtcActivityWithoutQuote', 'getActivityWithoutBtcQuote'] as const)(
    '%s lists the entries newest first, with their BTC and no dollars, and reads no price',
    async method => {
      const { activityService, price } = service();
      const activity = await activityService[method](account);
      expect(activity).toMatchObject([
        { type: 'receiveAsset', txid: newer.txid, value: { crypto: createMoney(20_000, 'BTC') } },
        { type: 'receiveAsset', txid: older.txid, value: { crypto: createMoney(100_000, 'BTC') } },
      ]);
      expect(activity.map(item => 'value' in item && item.value && 'quote' in item.value)).toEqual([
        false,
        false,
      ]);
      expect(price).not.toHaveBeenCalled();
    }
  );

  it('fails when the transactions cannot be read', async () => {
    const { activityService } = service({ transactionsFail: true });
    await expect(activityService.getActivityWithoutBtcQuote(account)).rejects.toThrow(
      'txs: HTTP 503'
    );
  });

  it('is empty for an account without a Bitcoin address', async () => {
    const { activityService } = service();
    expect(await activityService.getBtcActivityWithoutQuote({ id: account.id })).toEqual([]);
  });
});

describe('the BTC activity with a price', () => {
  it('has the same entries with their value in dollars', async () => {
    const { activityService, price } = service();
    price.mockResolvedValue(
      createMarketData(createMarketPair('BTC', 'USD'), createMoney(100_000_00, 'USD'))
    );
    expect(await activityService.getActivityByAsset(account, btcAsset)).toMatchObject([
      { txid: newer.txid, value: { quote: createMoney(20_00, 'USD') } },
      { txid: older.txid, value: { quote: createMoney(100_00, 'USD') } },
    ]);
  });
});
