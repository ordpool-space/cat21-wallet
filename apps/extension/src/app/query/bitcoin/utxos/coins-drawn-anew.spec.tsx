// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  plainSendCta,
  planPlainSendCoins,
} from '@app/features/plain-send-coins/plain-send-coins.model';

import type { AccountCoins } from './account-coins';
import { type CoinSetState, useCurrentUtxos } from './utxos.hooks';

/* The coin set of an account on one screen and then on the next, with the real query. Only the
   read of the coins is given, with the account and the network it is for. */

const given = vi.hoisted(() => ({
  read: () => Promise.reject<object>(new Error('not set')),
  reads: 0,
  networkId: 'mainnet',
}));
vi.mock('./account-coins', () => ({ readAccountCoins: () => (given.reads++, given.read()) }));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ id: given.networkId }),
}));
const request = { account: { id: { fingerprint: 'f', accountIndex: 0 } } };
vi.mock('@app/services/accounts/use-account-request', () => ({ useAccountRequest: () => request }));
vi.mock('@app/services/accounts/use-native-segwit-account-request', () => ({
  useNativeSegwitAccountRequest: () => request,
}));
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers: vi.fn() }));

const none: AccountCoins = {
  confirmed: [],
  inbound: [],
  outbound: [],
  protected: [],
  dust: [],
  unspendable: [],
  available: [],
  unchecked: [],
};

let client: QueryClient;
let told: CoinSetState[] = [];
function Coins() {
  told.push(useCurrentUtxos().coinState);
  return null;
}
function open() {
  function screenOf(key: string) {
    return (
      <QueryClientProvider client={client}>
        <Coins key={key} />
      </QueryClientProvider>
    );
  }
  const { rerender } = render(screenOf('first'));
  return {
    /** The next screen, in place of the first one. */
    drawAnew() {
      told = [];
      rerender(screenOf('next'));
    },
    drawAgain: () => rerender(screenOf('first')),
  };
}
async function pass(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms + 1));
}
function statesTold() {
  return [...new Set(told.map(({ state }) => state))];
}
/** What the buttons that spend these coins do. */
function ctaOf(coinSet: CoinSetState['state']) {
  return plainSendCta(
    planPlainSendCoins({
      coinSet,
      coins: [],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: () => ({ state: 'scanning' }),
    })
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  told = [];
  given.reads = 0;
  given.networkId = 'mainnet';
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

it('goes on loading, with nothing to send, on the next screen while it is first read', async () => {
  const answer = Promise.withResolvers<object>();
  given.read = () => answer.promise;
  const screen = open();
  await pass();
  screen.drawAnew();
  await pass(10_000);
  expect(given.reads).toBe(2);
  expect(statesTold()).toEqual(['loading']);
  expect(ctaOf('loading').held).toBe(true);

  answer.resolve(none);
  await pass();
  expect(statesTold()).toEqual(['loading', 'known']);
});

it('is not known without a connection, and does not load', async () => {
  onlineManager.setOnline(false);
  const screen = open();
  await pass();
  screen.drawAnew();
  await pass();
  expect(given.reads).toBe(0);
  expect(told.at(-1)?.state).toBe('unknown');
});

it('is not known, and does not load for ever, when its read is off', async () => {
  client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  open().drawAnew();
  await pass(60_000);
  expect(given.reads).toBe(0);
  expect(statesTold()).toEqual(['unknown']);
});

function reasonTold() {
  const last = told.at(-1);
  return last?.state === 'unknown' ? last.errorMessage : null;
}
function fail(why: string) {
  return () => Promise.reject<object>(new Error(why));
}
function never() {
  return new Promise<never>(() => undefined);
}

it('says why at once on the next screen, and until there is an answer', async () => {
  given.read = fail('HTTP 503');
  const screen = open();
  await pass();
  expect(reasonTold()).toBe('HTTP 503');

  const answer = Promise.withResolvers<object>();
  given.read = () => answer.promise;
  screen.drawAnew();
  await pass();
  expect(given.reads).toBe(2);
  expect(new Set(told.map(coins => coins.state === 'unknown' && coins.errorMessage))).toEqual(
    new Set(['HTTP 503'])
  );
  expect(told.at(-1)).toMatchObject({ isRetrying: true });

  answer.resolve(none);
  await pass();
  expect(told.at(-1)).toEqual({ state: 'known' });
  given.read = never;
  await pass(20_000);
  screen.drawAgain();
  await pass();
  expect(given.reads).toBe(3);
  expect(told.at(-1)).toEqual({ state: 'known' });
});

it('never says why another network failed', async () => {
  given.networkId = 'testnet4';
  given.read = fail('testnet4: HTTP 503');
  const screen = open();
  await pass();
  given.networkId = 'mainnet';
  given.read = fail('mainnet: HTTP 500');
  screen.drawAgain();
  await pass();
  expect(reasonTold()).toBe('mainnet: HTTP 500');

  given.networkId = 'testnet4';
  given.read = never;
  screen.drawAgain();
  await pass();
  expect(reasonTold()).toBe('testnet4: HTTP 503');

  given.networkId = 'signet';
  screen.drawAgain();
  await pass();
  expect(told.at(-1)).toEqual({ state: 'loading' });
});

it('forgets why with the wallet', async () => {
  given.read = fail('HTTP 503');
  const screen = open();
  await pass();
  expect(reasonTold()).toBe('HTTP 503');
  given.read = never;
  client.clear();
  screen.drawAnew();
  await pass();
  expect(statesTold()).toEqual(['loading']);
});
