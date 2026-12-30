// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { type ReactNode, useState } from 'react';

import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { btcAsset, stxAsset } from '@leather.io/constants';
import {
  type AccountId,
  type OwnedUtxo,
  createMarketData,
  createMarketPair,
} from '@leather.io/models';
import type { AccountRequest, UtxoTotals } from '@leather.io/services';
import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import {
  type CurrentBtcBalance,
  useBtcAccountBalance,
  useCurrentBtcBalance,
  useNativeSegwitBtcAccountBalance,
  useTaprootBtcAccountBalance,
} from '@app/query/bitcoin/balance/btc-balance.hooks';
import type { PricedAmount } from '@app/query/bitcoin/balance/btc-balance.query';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';
import { useMarketData } from '@app/query/common/market-data/market-data.query';

import {
  useAccountTotalBalance,
  useCurrentAccountAvailableBalance,
  useCurrentAccountTotalBalance,
} from './account-balance.query';
import { useRetryHomeBalances } from './use-retry-home-balances';

/* The balances of Home, the choice before sending and the lists of accounts, with the real
   balance service in a real query client. Only the coins and the price are given. */

const network = vi.hoisted(() => ({
  coins: (_index?: number, _exclusions?: AccountRequest['exclusions']) =>
    Promise.reject<unknown>(new Error('not set')),
  price: () => Promise.reject<{ time: number; USD: number }>(new Error('not set')),
}));

const settingsOf = vi.hoisted(() => ({ networkId: 'mainnet' }));

vi.mock('@leather.io/services', async importOriginal => {
  const services = await importOriginal<typeof import('@leather.io/services')>();
  const { defaultNetworksKeyedById } = await import('@leather.io/models');
  const settings = {
    getSettings: () => ({
      network: defaultNetworksKeyedById.mainnet,
      quoteCurrency: 'USD' as const,
      assetVisibility: {},
    }),
  };
  const utxos: InstanceType<typeof services.UtxosService> = Object.create(
    services.UtxosService.prototype
  );
  const market: InstanceType<typeof services.MarketDataService> = Object.create(
    services.MarketDataService.prototype
  );
  Object.assign(utxos, {
    getAccountUtxos: ({ account, exclusions }: AccountRequest) =>
      network.coins(account.id.accountIndex, exclusions),
  });
  Object.assign(market, {
    getMarketData: async () => priceInCents((await network.price()).USD),
  });
  const balances = new services.BtcBalancesService(settings, utxos, market);
  return {
    ...services,
    fetchOrdpoolPrices: () => network.price(),
    getBtcBalancesService: () => balances,
    getAccountBalancesService: () => ({
      getTotalBalance: async () =>
        (await balances.getBtcAccountBalance({ account })).quote.totalBalance,
      getAvailableBalance: async () => {
        const { quote, unchecked } = await balances.getBtcAccountBalance({ account });
        return unchecked.length > 0
          ? { state: 'unchecked', uncheckedCount: unchecked.length, causes: [unchecked[0].cause] }
          : { state: 'known', value: quote.availableBalance };
      },
    }),
  };
});
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers: vi.fn() }));
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: (id: AccountId) => ({ id }),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account }),
}));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => account.id }));
vi.mock('@app/hooks/use-user-settings', () => ({
  useUserSettings: () => ({
    quoteCurrency: 'USD',
    network: { id: settingsOf.networkId },
    assetVisibility: {},
  }),
}));

const account = { id: { fingerprint: 'f', accountIndex: 0 } };

function priceInCents(dollars: number) {
  return createMarketData(createMarketPair('BTC', 'USD'), createMoney(dollars * 100, 'USD'));
}

function coin(txid: string, value: number): OwnedUtxo {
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
const spendable = coin('a'.repeat(64), 100_000);
const cat = coin('c'.repeat(64), 20_000);
const held = coin('d'.repeat(64), 8_000);

function utxosOf(unchecked: UtxoTotals['unchecked'] = []): UtxoTotals {
  const kept = [cat, ...unchecked.map(({ utxo }) => utxo)];
  return {
    confirmed: [spendable, ...kept],
    inbound: [],
    outbound: [],
    protected: kept,
    dust: [],
    unspendable: kept,
    available: [spendable],
    unchecked,
  };
}

function down() {
  return Promise.reject(new Error('ordpool prices: HTTP 503'));
}
/** A price taken just now. */
function priceNow(dollars: number) {
  return { time: Math.floor(Date.now() / 1000), USD: dollars };
}
function known() {
  return Promise.resolve(priceNow(50_000));
}
function never() {
  return new Promise<never>(() => undefined);
}

const reads = { coins: 0, price: 0 };
function serve(answers: { coins?: typeof network.coins; price?: typeof network.price }) {
  const { coins, price } = answers;
  if (coins) network.coins = (...asked) => (reads.coins++, coins(...asked));
  if (price) network.price = () => (reads.price++, price());
}

function useHome() {
  return {
    row: useBtcAccountBalance(account.id),
    total: useCurrentAccountTotalBalance(),
    available: useCurrentAccountAvailableBalance(),
    form: useCurrentBtcBalance(),
    retry: useRetryHomeBalances(),
  };
}

let client: QueryClient;
function open<T>(useScreen: () => T) {
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return renderHook(useScreen, { wrapper }).result;
}
/** Lets the reads end, and then `ms` pass. */
async function pass(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms + 1));
}

/** An amount as Home shows it: in bitcoin, and its value in dollars below. */
function linesOf({ btc, quote }: PricedAmount) {
  return [formatCurrency(btc), quote && formatCurrency(quote)];
}

function textOf(home: ReturnType<typeof useHome>) {
  const { row, total, available } = home;
  const amount = available.value?.state === 'known' ? available.value.value : null;
  return {
    btc: row.value && formatCurrency(row.value.btc.totalBalance),
    dollars: row.value?.quote ? formatCurrency(row.value.quote.totalBalance) : null,
    total: total.value && linesOf(total.value),
    available: amount && linesOf(amount),
  };
}
const inBtc = {
  btc: '120\u00a0000\u00a0sats',
  dollars: null,
  total: ['120\u00a0000\u00a0sats', null],
  available: ['100\u00a0000\u00a0sats', null],
};
const inDollars = {
  btc: '120\u00a0000\u00a0sats',
  dollars: '$60.00',
  total: ['120\u00a0000\u00a0sats', '$60.00'],
  available: ['100\u00a0000\u00a0sats', '$50.00'],
};
function statesOf({ row, total, available }: ReturnType<typeof useHome>) {
  return [row.state, total.state, available.state];
}
function failuresOf({ row, total, available }: ReturnType<typeof useHome>) {
  return [row.errorMessage, total.errorMessage, available.errorMessage];
}
function isKnown(balance: CurrentBtcBalance) {
  return balance.state === 'known';
}

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  reads.coins = 0;
  reads.price = 0;
  serve({ coins: () => Promise.resolve(utxosOf()), price: known });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  settingsOf.networkId = 'mainnet';
  vi.useRealTimers();
});

describe('the balances of an account', () => {
  it('are in BTC and in dollars with a price', async () => {
    const home = open(useHome);
    await pass();
    expect(textOf(home.current)).toEqual(inDollars);
  });

  it('are in BTC, with no dollars, when only the price cannot be read', async () => {
    serve({ price: down });
    const home = open(useHome);
    await pass();
    expect(statesOf(home.current)).toEqual(['success', 'success', 'success']);
    expect(textOf(home.current)).toEqual(inBtc);
  });

  it('are in BTC while the first read of the price has not ended', async () => {
    serve({ price: never });
    const home = open(useHome);
    await pass();
    expect(isKnown(home.current.form)).toBe(true);
    expect(statesOf(home.current)).toEqual(['success', 'success', 'success']);
    expect(textOf(home.current)).toEqual(inBtc);
  });

  it.each([
    ['is known', known],
    ['is still read', never],
  ])('are loading until the coins are read, when the price %s', async (_, price) => {
    serve({ coins: never, price });
    const home = open(useHome);
    await pass();
    expect(statesOf(home.current)).toEqual(['loading', 'loading', 'loading']);
  });

  it.each([
    ['is known', known],
    ['cannot be read', down],
    ['is still read', never],
  ])('are not known, with the reason, without the coins, when the price %s', async (_, price) => {
    serve({ coins: () => Promise.reject(new Error('utxos: HTTP 503')), price });
    const home = open(useHome);
    await pass();
    for (const { state, errorMessage } of [
      home.current.row,
      home.current.total,
      home.current.available,
    ]) {
      expect({ state, errorMessage }).toEqual({ state: 'error', errorMessage: 'utxos: HTTP 503' });
    }
  });

  it('have no available amount without a price while a coin is not checked', async () => {
    serve({
      coins: () => Promise.resolve(utxosOf([{ utxo: held, cause: 'cat21-ord: HTTP 503' }])),
      price: down,
    });
    const home = open(useHome);
    await pass();
    expect(home.current.available.value).toEqual({
      state: 'unchecked',
      uncheckedCount: 1,
      causes: ['cat21-ord: HTTP 503'],
    });
    expect(textOf(home.current).total).toEqual(['128\u00a0000\u00a0sats', null]);
  });

  it('stay unknown, with the reason, while the coins are read again', async () => {
    serve({ coins: () => Promise.reject(new Error('utxos: HTTP 503')) });
    const home = open(useHome);
    await pass();
    serve({ coins: never });
    await pass(30_000);
    expect(reads.coins).toBe(2);
    expect(home.current.retry.isRetrying).toBe(true);
    expect(failuresOf(home.current)).toEqual(Array(3).fill('utxos: HTTP 503'));
  });

  it('stay known when a later read of the coins fails', async () => {
    const home = open(useHome);
    await pass();
    serve({ coins: () => Promise.reject(new Error('utxos: HTTP 503')) });
    await pass(60_000);
    expect(reads.coins).toBe(3);
    expect(statesOf(home.current)).toEqual(['success', 'success', 'success']);
    expect(textOf(home.current)).toEqual(inDollars);
  });

  it('of one account never carry the failure of another', async () => {
    serve({ coins: index => Promise.reject(new Error(`utxos ${index}: HTTP 503`)) });
    const shown = open(() => {
      const [index, show] = useState(0);
      return { show, total: useAccountTotalBalance({ ...account.id, accountIndex: index }) };
    });
    open(() => useAccountTotalBalance({ ...account.id, accountIndex: 1 }));
    await pass(20_000);
    expect(shown.current.total.errorMessage).toBe('utxos 0: HTTP 503');
    serve({ coins: never });
    act(() => shown.current.show(1));
    await pass();
    expect(shown.current.total).toEqual({ state: 'error', errorMessage: 'utxos 1: HTTP 503' });
  });

  it('are read again with one press', async () => {
    serve({ coins: () => Promise.reject(new Error('utxos: HTTP 503')) });
    const home = open(useHome);
    await pass();
    serve({ coins: () => Promise.resolve(utxosOf()) });
    reads.coins = 0;
    act(() => home.current.retry.retry());
    await pass();
    expect(reads.coins).toBe(1);
    expect(textOf(home.current)).toEqual(inDollars);
  });

  it('of a list of accounts are not read every 30 seconds', async () => {
    const total = open(() => useAccountTotalBalance(account.id));
    await pass(90_000);
    expect(total.current.state).toBe('success');
    expect(reads.coins).toBe(1);
  });
});

describe('a price that cannot be read', () => {
  it('is read again every 30 seconds until there is one, with the balance on the screen', async () => {
    serve({ price: down });
    const home = open(useHome);
    await pass();
    expect(reads.price).toBe(1);
    await pass(30_000);
    expect(reads.price).toBe(2);
    expect(textOf(home.current)).toEqual(inBtc);

    serve({ price: never });
    await pass(30_000);
    expect(reads.price).toBe(3);
    expect(textOf(home.current)).toEqual(inBtc);
  });

  it('gives the dollars once there is one', async () => {
    serve({ price: down });
    const home = open(useHome);
    await pass();
    serve({ price: known });
    await pass(30_000);
    expect(textOf(home.current)).toEqual(inDollars);
  });

  it('is not read again in a window nobody sees', async () => {
    serve({ price: down });
    open(useHome);
    await pass();
    focusManager.setFocused(false);
    await pass(120_000);
    expect(reads.price).toBe(1);
  });
});

describe('a price that is known', () => {
  it('is read again every minute, with a balance on the screen', async () => {
    const home = open(useHome);
    await pass();
    await pass(58_000);
    expect(reads.price).toBe(1);
    serve({ price: () => Promise.resolve(priceNow(60_000)) });
    await pass(2_000);
    expect(reads.price).toBe(2);
    expect(textOf(home.current)).toEqual({
      ...inDollars,
      dollars: '$72.00',
      total: ['120\u00a0000\u00a0sats', '$72.00'],
      available: ['100\u00a0000\u00a0sats', '$60.00'],
    });
    await pass(60_000);
    expect(reads.price).toBe(3);
  });

  it.each([
    ['fails', down],
    ['has not ended', never],
  ])('stays, with no loading state, while the next read %s', async (_, price) => {
    const home = open(useHome);
    await pass();
    serve({ price });
    await pass(60_000);
    expect(reads.price).toBe(2);
    expect(statesOf(home.current)).toEqual(['success', 'success', 'success']);
    expect(textOf(home.current)).toEqual(inDollars);
  });

  it('is not read again in a window nobody sees', async () => {
    open(useHome);
    await pass();
    focusManager.setFocused(false);
    await pass(300_000);
    expect(reads.price).toBe(1);
  });

  it('is gone from an open page three hours after it was taken, and comes back with the next one', async () => {
    const home = open(useHome);
    await pass();
    serve({ price: down });
    await pass(179 * 60_000);
    expect(textOf(home.current)).toEqual(inDollars);
    await pass(2 * 60_000);
    expect(textOf(home.current)).toEqual(inBtc);
    serve({ price: known });
    await pass(30_000);
    expect(textOf(home.current)).toEqual(inDollars);
  });

  it('is not read again by a form with no balance in dollars', async () => {
    const form = open(() => ({
      balance: useCurrentBtcBalance(),
      price: useCryptoCurrencyMarketDataMeanAverage('BTC'),
    }));
    await pass(300_000);
    expect(form.current.price).not.toBeNull();
    expect(reads.price).toBe(1);
  });

  it('comes from the server every minute, not from the answer the service keeps', async () => {
    const { fetchOrdpoolPrices, resetOrdpoolPricesCache } =
      await vi.importActual<typeof import('@leather.io/services')>('@leather.io/services');
    resetOrdpoolPricesCache();
    const start = Date.now();
    const requestedAt: number[] = [];
    vi.stubGlobal('fetch', async () => {
      requestedAt.push(Date.now() - start);
      await new Promise(resolve => setTimeout(resolve, 400));
      return Response.json(priceNow(50_000));
    });
    serve({ price: fetchOrdpoolPrices });
    const home = open(useHome);
    await pass(181_500);
    expect(requestedAt).toEqual([0, 60_400, 120_800, 181_200]);
    expect(textOf(home.current)).toEqual(inDollars);
  });
});

describe('the balances and the price on the page of bitcoin', () => {
  function usePage() {
    return {
      segwit: useNativeSegwitBtcAccountBalance(account.id),
      taproot: useTaprootBtcAccountBalance(account.id),
      price: useMarketData(btcAsset),
      other: useMarketData(stxAsset),
    };
  }

  it('are known without a price, which is missing for both', async () => {
    serve({ price: down });
    const page = open(usePage);
    await pass();
    const { segwit, taproot, price } = page.current;
    for (const { value } of [segwit, taproot]) {
      expect(value && formatCurrency(value.btc.totalBalance)).toBe(inBtc.btc);
      expect(value?.quote).toBeNull();
    }
    expect(price.state).toBe('error');
    expect(reads).toEqual({ coins: 2, price: 1 });
  });

  it('are the coins of each address type alone', async () => {
    const coinsAt = {
      segwit: coin('1'.repeat(64), 100_000),
      taproot: coin('2'.repeat(64), 30_000),
    };
    serve({
      coins: (_, exclusions) => {
        const available = [
          ...(exclusions?.nativeSegwitAddresses ? [] : [coinsAt.segwit]),
          ...(exclusions?.taprootAddresses ? [] : [coinsAt.taproot]),
        ];
        const none = { inbound: [], outbound: [], protected: [], dust: [], unspendable: [] };
        return Promise.resolve({ ...none, confirmed: available, available, unchecked: [] });
      },
    });
    const page = open(usePage);
    await pass();
    const { segwit, taproot } = page.current;
    expect(segwit.value && formatCurrency(segwit.value.btc.totalBalance)).toBe(
      '100\u00a0000\u00a0sats'
    );
    expect(taproot.value && formatCurrency(taproot.value.btc.totalBalance)).toBe(
      '30\u00a0000\u00a0sats'
    );
  });

  it('have the same price, and change with it', async () => {
    const page = open(usePage);
    await pass();
    serve({ price: () => Promise.resolve(priceNow(60_000)) });
    await pass(60_000);
    const { segwit, price } = page.current;
    expect(price.value && formatCurrency(price.value.price)).toBe('$60,000.00');
    expect(segwit.value?.quote && formatCurrency(segwit.value.quote.totalBalance)).toBe('$72.00');
    expect(page.current.other.state).toBe('error');
  });

  it('are known in BTC while the first read of the price has not ended', async () => {
    serve({ price: never });
    const page = open(usePage);
    await pass();
    for (const { value } of [page.current.segwit, page.current.taproot]) {
      expect(value && formatCurrency(value.btc.totalBalance)).toBe(inBtc.btc);
      expect(value?.quote).toBeNull();
    }
    expect(page.current.price.state).toBe('loading');
  });
});

describe('the balances on a page that is drawn anew', () => {
  function useRow() {
    return useBtcAccountBalance(account.id).state;
  }
  function useTotal() {
    return useCurrentAccountTotalBalance().state;
  }
  function useAvailable() {
    return useCurrentAccountAvailableBalance().state;
  }
  function useForm() {
    return useCurrentBtcBalance().state;
  }
  function useList() {
    return useAccountTotalBalance(account.id).state;
  }
  function usePage() {
    return useNativeSegwitBtcAccountBalance(account.id).state;
  }
  const screens = {
    row: useRow,
    total: useTotal,
    available: useAvailable,
    form: useForm,
    list: useList,
    page: usePage,
  };
  type Screen = keyof typeof screens;

  function Shown({ useState: useShownState, told }: { useState(): string; told: string[] }) {
    told.push(useShownState());
    return null;
  }
  /** Shows `first`, and then `next` in its place, and tells what `next` says. */
  function openThenDrawAnew(first: Screen, next: Screen) {
    const told: string[] = [];
    function screenOf(name: Screen, key: string, says: string[]) {
      return (
        <QueryClientProvider client={client}>
          <Shown key={key} useState={screens[name]} told={says} />
        </QueryClientProvider>
      );
    }
    const { rerender } = render(screenOf(first, 'first', []));
    return { told, drawAnew: () => rerender(screenOf(next, 'next', told)) };
  }

  it.each<[Screen, Screen]>([
    ['row', 'row'],
    ['total', 'total'],
    ['available', 'available'],
    ['form', 'form'],
    ['page', 'page'],
    ['list', 'row'],
    ['list', 'total'],
  ])('go on loading while the coins are first read: %s, then %s', async (first, next) => {
    const coins = Promise.withResolvers<UtxoTotals>();
    serve({ coins: () => coins.promise });
    const { told, drawAnew } = openThenDrawAnew(first, next);
    await pass();
    drawAnew();
    await pass(10_000);
    expect(reads.coins).toBe(2);
    expect(new Set(told)).toEqual(new Set(['loading']));

    coins.resolve(utxosOf());
    await pass();
    expect(told.at(-1)).toBe(next === 'form' ? 'known' : 'success');
    expect(new Set(told).size).toBe(2);
  });

  it.each<[Screen, string]>([
    ['row', 'error'],
    ['form', 'unknown'],
  ])('are not known without a connection, and do not load: %s', async (name, notKnown) => {
    onlineManager.setOnline(false);
    const { told, drawAnew } = openThenDrawAnew(name, name);
    await pass();
    drawAnew();
    await pass();
    expect(reads.coins).toBe(0);
    expect(told.at(-1)).toBe(notKnown);
  });

  it.each<[Screen, string, string]>([
    ['row', 'error', 'success'],
    ['form', 'unknown', 'known'],
  ])(
    'are not known when the connection is lost during the first read: %s',
    async (name, notKnown, known) => {
      serve({ coins: never });
      const { told, drawAnew } = openThenDrawAnew(name, name);
      await pass();
      onlineManager.setOnline(false);
      drawAnew();
      await pass();
      expect(reads.coins).toBe(1);
      expect(told.at(-1)).toBe(notKnown);

      const coins = Promise.withResolvers<UtxoTotals>();
      serve({ coins: () => coins.promise });
      onlineManager.setOnline(true);
      await pass();
      expect(reads.coins).toBe(2);
      expect(told.at(-1)).toBe('loading');
      coins.resolve(utxosOf());
      await pass();
      expect(told.at(-1)).toBe(known);
    }
  );

  it.each<[Screen, string]>([
    ['row', 'error'],
    ['form', 'unknown'],
  ])('are not known, and do not load for ever, when their read is off: %s', async (name, state) => {
    client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    const { told, drawAnew } = openThenDrawAnew(name, name);
    await pass();
    drawAnew();
    await pass(60_000);
    expect(reads.coins).toBe(0);
    expect(new Set(told)).toEqual(new Set([state]));
  });
});

describe('why the coins could not be read', () => {
  function useReasons() {
    const form = useCurrentBtcBalance();
    return {
      row: useBtcAccountBalance(account.id).errorMessage,
      total: useCurrentAccountTotalBalance().errorMessage,
      form: form.state === 'unknown' ? form.errorMessage : undefined,
      state: form.state,
    };
  }
  /** Every balance says that the coins of `networkId` could not be read, and why. */
  function whyOf(networkId: string) {
    const reason = `${networkId}: HTTP 503`;
    return { row: reason, total: reason, form: reason, state: 'unknown' };
  }
  const why = whyOf('mainnet');

  it('is the same in the total and in the row on a page drawn while they are read again', async () => {
    serve({ coins: () => Promise.reject(new Error('mainnet: HTTP 503')) });
    open(useCurrentBtcBalance);
    await pass();
    serve({ coins: never });
    await pass(30_000);
    expect(reads.coins).toBe(2);
    expect(open(useReasons).current).toEqual(why);
  });

  it('is told on Home when only the list of accounts saw it', async () => {
    serve({ coins: () => Promise.reject(new Error('mainnet: HTTP 503')) });
    open(() => useAccountTotalBalance(account.id));
    await pass();
    serve({ coins: never });
    void client.refetchQueries();
    await pass();
    expect(reads.coins).toBe(2);
    expect(open(useReasons).current).toEqual(why);
  });

  it('is gone with the first answer, also when they are read again later', async () => {
    serve({ coins: () => Promise.reject(new Error('mainnet: HTTP 503')) });
    const shown = open(useReasons);
    await pass();
    expect(shown.current).toEqual(why);
    serve({ coins: () => Promise.resolve(utxosOf()) });
    await pass(30_000);
    expect(shown.current).toEqual({ state: 'known' });
    serve({ coins: never });
    await pass(30_000);
    expect(shown.current).toEqual({ state: 'known' });
  });

  it('is not that of another network, which failed before and is read again', async () => {
    serve({ coins: () => Promise.reject(new Error(`${settingsOf.networkId}: HTTP 503`)) });
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    }
    settingsOf.networkId = 'testnet4';
    renderHook(useReasons, { wrapper });
    await pass();
    settingsOf.networkId = 'mainnet';
    const { result, rerender } = renderHook(useReasons, { wrapper });
    await pass(20_000);
    expect(result.current).toEqual(why);
    serve({ coins: never });
    await pass(10_000);
    settingsOf.networkId = 'testnet4';
    rerender();
    await pass();
    expect(result.current).toEqual(whyOf('testnet4'));
  });

  it('is not that of another network', async () => {
    serve({ coins: () => Promise.reject(new Error('mainnet: HTTP 503')) });
    const { result, rerender } = renderHook(useReasons, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await pass();
    expect(result.current).toEqual(why);
    serve({ coins: never });
    settingsOf.networkId = 'testnet4';
    rerender();
    await pass();
    expect(result.current).toEqual({ state: 'loading' });
  });
});
