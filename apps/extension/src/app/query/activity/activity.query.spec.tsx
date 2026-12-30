// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { type ReactNode } from 'react';

import {
  QueryClient,
  QueryClientProvider,
  dehydrate,
  focusManager,
  hydrate,
} from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { btcAsset } from '@leather.io/constants';
import {
  type Activity,
  type BitcoinTransaction,
  type Money,
  defaultNetworksKeyedById,
} from '@leather.io/models';
import { createActivityByAssetQueryConfig } from '@leather.io/queries';
import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { useMarketData } from '@app/query/common/market-data/market-data.query';

import { useActivity, useActivityByAsset } from './activity.query';

/* The history of bitcoin with the real activity service in a real query client, beside the price
   its page shows. Only the transactions and the price are given. */

type Price = () => Promise<{ time: number; USD: number }>;
const network = vi.hoisted(() => ({
  transactions: (_index: number) => Promise.reject<BitcoinTransaction[]>(new Error('not set')),
  price: () => Promise.reject<{ time: number; USD: number }>(new Error('not set')),
}));

vi.mock('@leather.io/services', async importOriginal => {
  const services = await importOriginal<typeof import('@leather.io/services')>();
  const transactions: InstanceType<typeof services.BitcoinTransactionsService> = Object.create(
    services.BitcoinTransactionsService.prototype
  );
  const market: InstanceType<typeof services.MarketDataService> = Object.create(
    services.MarketDataService.prototype
  );
  Object.assign(transactions, {
    getAccountTransactions: ({ id }: typeof account) => network.transactions(id.accountIndex),
  });
  Object.assign(market, { getMarketData: () => network.price() });
  const unused = Object.create(null);
  const activity = new services.ActivityService(
    unused,
    unused,
    transactions,
    market,
    unused,
    unused
  );
  return {
    ...services,
    fetchOrdpoolPrices: () => network.price(),
    getActivityService: () => activity,
  };
});
vi.mock('@app/hooks/use-user-settings', () => ({ useUserSettings: () => settings }));

const settings = {
  quoteCurrency: 'USD' as const,
  network: defaultNetworksKeyedById.mainnet,
  assetVisibility: {},
};
const account = accountAt(0);

function accountAt(accountIndex: number) {
  return {
    id: { fingerprint: 'f', accountIndex },
    bitcoin: {
      nativeSegwitDescriptor: `wpkh(${accountIndex})`,
      taprootDescriptor: `tr(${accountIndex})`,
      zeroIndexNativeSegwitPayerAddress: `bc1q${accountIndex}`,
      zeroIndexTaprootPayerAddress: `bc1p${accountIndex}`,
    },
  };
}

function received(value: string): BitcoinTransaction {
  return {
    txid: 'a'.repeat(64),
    height: 840_000,
    time: 1_800_000_000,
    vin: [],
    vout: [{ n: 0, address: 'bc1qmine', value, owned: true }],
  };
}

function priceOf(dollars: number): Price {
  return () => Promise.resolve({ time: Math.floor(Date.now() / 1000), USD: dollars });
}
const known = priceOf(50_000);
function down() {
  return Promise.reject(new Error('ordpool prices: HTTP 503'));
}
function never() {
  return new Promise<never>(() => undefined);
}

let transactionReads = 0;
function serve(answers: { transactions?: typeof network.transactions; price?: Price }) {
  const { transactions, price } = answers;
  if (transactions) network.transactions = index => (transactionReads++, transactions(index));
  if (price) network.price = price;
}

let client: QueryClient;
function open(index = 0) {
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const { rerender, result } = renderHook(
    (shown: number) => ({
      history: useActivityByAsset(accountAt(shown), btcAsset),
      everything: useActivity(accountAt(shown)),
      price: useMarketData(btcAsset),
    }),
    { initialProps: index, wrapper }
  );
  return {
    show: rerender,
    page: () => ({
      history: amountsOf(result.current.history.data),
      everything: amountsOf(result.current.everything.data),
      price: textOf(result.current.price.value?.price),
    }),
    failure: () => result.current.history.error?.message,
  };
}

function textOf(money?: Money) {
  return money && formatCurrency(money);
}
function amountsOf(items?: { balances: { crypto?: Money; quote?: Money } }[]) {
  return items?.map(({ balances }) => [textOf(balances.crypto), textOf(balances.quote)]);
}
/** The page with one payment, of which both lists tell the same. */
function pageWith(sats: string, dollars?: string, price?: string) {
  const amounts = [[`${sats}\u00a0sats`, dollars]];
  return { history: amounts, everything: amounts, price };
}

/** Lets the reads end, and then `ms` pass. */
async function pass(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms + 1));
}

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  serve({ transactions: () => Promise.resolve([received('40000')]), price: known });
  transactionReads = 0;
});
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

describe('the history of bitcoin', () => {
  it('has its amounts in BTC while the first read of the price has not ended', async () => {
    serve({ price: never });
    const { page } = open();
    await pass();
    expect(page()).toEqual(pageWith('40\u00a0000'));
  });

  it('gets its dollars once there is a price, without being read again', async () => {
    const priceRead = Promise.withResolvers<Awaited<ReturnType<Price>>>();
    serve({ price: () => priceRead.promise });
    const { page } = open();
    await pass();
    expect(page()).toEqual(pageWith('40\u00a0000'));
    const readsBefore = transactionReads;
    priceRead.resolve(await priceOf(50_000)());
    await pass();
    expect(page()).toEqual(pageWith('40\u00a0000', '$20.00', '$50,000.00'));
    expect(transactionReads).toBe(readsBefore);
  });

  it('has the dollars of the price the page shows, and changes with it', async () => {
    const { page } = open();
    await pass();
    expect(page()).toEqual(pageWith('40\u00a0000', '$20.00', '$50,000.00'));
    const readsBefore = transactionReads;
    serve({ price: priceOf(60_000) });
    await pass(60_000);
    expect(page()).toEqual(pageWith('40\u00a0000', '$24.00', '$60,000.00'));
    expect(transactionReads).toBe(readsBefore);
  });

  it('stays in BTC when the price cannot be read', async () => {
    serve({ price: down });
    const { page } = open();
    await pass();
    expect(page()).toEqual(pageWith('40\u00a0000'));
  });

  it.each([
    ['is still read', never, undefined, undefined],
    ['cannot be read', down, undefined, undefined],
    ['is another one', known, '$20.00', '$50,000.00'],
  ])('has no dollars it was stored with, when the price %s', async (_, price, dollars, shown) => {
    const crypto = createMoney(40_000, 'BTC');
    const stored: Activity = {
      type: 'receiveAsset',
      level: 'account',
      account: account.id,
      timestamp: 1_800_000_000,
      status: 'success',
      asset: btcAsset,
      txid: 'a'.repeat(64),
      senders: ['bc1qsender'],
      amount: crypto.amount,
      value: { crypto, quote: createMoney(99_00, 'USD') },
    };
    const before = new QueryClient();
    const { queryKey } = createActivityByAssetQueryConfig(account, btcAsset, settings);
    before.setQueryData(queryKey, [stored]);
    hydrate(client, dehydrate(before));
    serve({ transactions: never, price });
    const { page } = open();
    await pass();
    const { history } = pageWith('40\u00a0000', dollars);
    expect(page()).toEqual({ history, everything: undefined, price: shown });
  });

  it('has the payments and the dollars of its own account', async () => {
    serve({ transactions: index => Promise.resolve([received(index ? '80000' : '40000')]) });
    const { page, show } = open();
    await pass();
    expect(page()).toEqual(pageWith('40\u00a0000', '$20.00', '$50,000.00'));
    show(1);
    expect(page().history).toBeUndefined();
    await pass();
    expect(page()).toEqual(pageWith('80\u00a0000', '$40.00', '$50,000.00'));
  });

  it.each([
    ['is known', known],
    ['cannot be read', down],
    ['is still read', never],
  ])('is not known when the transactions cannot be read and the price %s', async (_, price) => {
    serve({ transactions: () => Promise.reject(new Error('txs: HTTP 503')), price });
    const { failure, page } = open();
    await pass();
    expect(failure()).toBe('txs: HTTP 503');
    expect(page().history).toBeUndefined();
  });
});
