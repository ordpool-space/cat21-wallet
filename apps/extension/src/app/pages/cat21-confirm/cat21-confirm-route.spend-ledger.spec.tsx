// @vitest-environment jsdom
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { hold } from '@tests/unit/approve-without-hold';
import { ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { storedRoot } from '@tests/unit/stored-root';
import { BroadcastOutcomeUnknownError, parseCatId } from 'ordpool-sdk/core';
import { REHYDRATE } from 'redux-persist';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { CAT21_LIMITS_PORT } from '@shared/cat21-limits-messages';
import { CAT21_SPEND_PORT } from '@shared/cat21-spend-messages';
import {
  DAY_NOT_CHECKED_NOTICE,
  DAY_NOT_CHECKED_TICK,
  type OpensAt,
  agentLockedDetail,
  agentWindowLockedSentence,
} from '@shared/cat21/damaged-spend-record';
import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import type { HeldAs } from '@shared/cat21/spent-outpoints';
import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';
import { RouteUrls } from '@shared/route-urls';
import { openStoredWallet, walletIdOf } from '@shared/storage/wallet-of-window';

import { postBidToCat21Orderbook } from '@app/common/cat21-orderbook/cat21-orderbook-client';
import { readAgainInterval } from '@app/common/hooks/use-read-again-while-held';
import { otherOwnerInRequestText, otherOwnerText } from '@app/common/nothing-signed';
import { AccountGate } from '@app/routes/account-gate';

import { Cat21ConfirmDialogRoute } from './cat21-confirm-route';
import type { DeclaredCat21Intent } from './declared-cat21-intent';
import { assertSignedAsShown } from './signed-as-shown';
import { useCat21RpcDeps } from './use-cat21-rpc-deps';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * The real confirm route on a Path-3 request (an agent's AUTONOMOUS mint
 * over the native host): the autoconfirm waits for today's booked spend from
 * the service worker's spend ledger before it confirms, because the caps
 * check counts from that figure. Mocked at the IO boundaries only: the
 * ledger's port (`chrome.runtime.connect`, the service worker's side), the
 * stashed request (`chrome.storage.session`), the answer to the agent
 * (`chrome.runtime.sendMessage`), and the wallet's store and keychain hooks
 * the deps read (account, keys,
 * network, the signer, which every case asserts is never reached). The
 * service, the SDK gate, the caps and the route run for real. The last block
 * runs the same harness on a manual mint in a wallet without coins.
 */

const ACCOUNT = { fingerprint: 'f00dbabe', accountIndex: 0 };
const ACCOUNT_KEY = 'f00dbabe:0';
const MADE_FOR = { accountId: ACCOUNT_KEY, networkId: 'mainnet' };
const PAYMENT = 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq';
const ORDINALS = 'bc1putuzj9lyfcm8fef9jpy85nmh33cxuq9u6wyuk536t9kemdk37yjqmkc0pg';
const RECIPIENT = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';
const REQUEST_ID = 'spend-ledger-wait';

interface LedgerPort {
  /** The port name the page connected with. */
  name: string;
  /** What the page asked the ledger. */
  request: unknown;
  /** Answers the page as the service worker would. */
  reply(message: unknown): void;
  /** Closes the port from the service worker's side, without an answer. */
  close(): void;
}

interface RouteMocks {
  /** The cost of an action cannot be worked out. */
  isCostLineLeftOut: boolean;
  ledger: LedgerPort | null;
  /** How many ports the page opened to the service worker. */
  connects: number;
  sign: ReturnType<typeof vi.fn>;
  /** Hands a signed transaction to the service worker. */
  send: ReturnType<typeof vi.fn>;
  /** Notes the coins of a transaction somebody else finishes. */
  note: ReturnType<typeof vi.fn>;
  /** The first step of posting a bid: the session with the orderbook. */
  signSession: ReturnType<typeof vi.fn>;
  sendMessage: ReturnType<typeof vi.fn>;
  policy: Record<string, unknown>;
  /** What the service worker answers a read of the limits, or nothing while it reads. */
  limits(): Promise<unknown>;
  /** The page's listeners on a change of the storage. */
  changed: Set<(changes: Record<string, unknown>, area: string) => void>;
  /** The stashed request: the agent's autonomous mint, or a manual one. */
  request: {
    mode: 'autonomous' | 'manual';
    transport: 'mcp-nmh' | 'popup';
    catId?: string;
    /** The bid the seller accepts, in place of a mint or a transfer. */
    bid?: Record<string, unknown>;
    /** The window's route, where the request alone does not tell it. */
    path?: string;
  };
  /** cat21-ord's record of a cat, by its key there. */
  fetchCat21(key: string): Promise<unknown>;
  /** The page's fresh read of the coin set; the funding gate holds until it settles. */
  fundingRead(): Promise<void>;
  /** The account's coins, read at every render and by every fresh read. */
  coins: { txid: string; vout: number; value: number; address: string }[];
  /** Coins a transaction of this wallet holds, and how. */
  inUse: { held: HeldAs; heldCoins: RouteMocks['coins'] } | null;
  fingerprint: string;
  accountIndex: number;
  networkId: string;
  /** What the stored state is set to. */
  stored: { fingerprint?: string; accountIndex: number; networkId: string };
  /** Whether the wallet is unlocked in this window. */
  isUnlocked: boolean;
  /** The fresh read of the coins a click makes. */
  clickRead(): Promise<void>;
  /** The coins a transaction the network no longer knows was signed for. */
  freedCoins(): Promise<Set<string>>;
  /** A bitcoin in US dollars, and who hears of another price. */
  dollars: number | null;
  onPrice: (() => void)[];
}

// The store reads the wallet of this window as soon as it is loaded.
await vi.hoisted(async () => {
  const { storedRoot } = await import('@tests/unit/stored-root');
  Object.assign(globalThis.chrome.storage.local, {
    get: () => Promise.resolve({ 'persist:root': storedRoot() }),
  });
});
const mocks = vi.hoisted(
  (): RouteMocks => ({
    isCostLineLeftOut: false,
    ledger: null,
    connects: 0,
    sign: vi.fn(),
    send: vi.fn(),
    note: vi.fn(),
    signSession: vi.fn(),
    sendMessage: vi.fn(() => Promise.resolve()),
    policy: {},
    limits: () => Promise.resolve(null),
    changed: new Set(),
    request: { mode: 'autonomous', transport: 'mcp-nmh' },
    fetchCat21: () => Promise.reject(new Error('no cat to read')),
    fundingRead: () => Promise.resolve(),
    coins: [],
    inUse: null,
    fingerprint: 'f00dbabe',
    accountIndex: 0,
    networkId: 'mainnet',
    stored: { accountIndex: 0, networkId: 'mainnet' },
    isUnlocked: true,
    clickRead: () => Promise.resolve(),
    freedCoins: () => Promise.resolve(new Set()),
    dollars: null,
    onPrice: [],
  })
);

// The real comparison, with its calls on record.
vi.mock('./signed-as-shown', async importOriginal => {
  const real = await importOriginal<typeof import('./signed-as-shown')>();
  return { ...real, assertSignedAsShown: vi.fn(real.assertSignedAsShown) };
});
// The real cost line, which a case can leave out.
vi.mock('@app/features/cat21-confirmation/cat21-cost-line.model', async importOriginal => {
  const real =
    await importOriginal<typeof import('@app/features/cat21-confirmation/cat21-cost-line.model')>();
  function describeCostLine(...args: Parameters<typeof real.describeCostLine>) {
    return mocks.isCostLineLeftOut ? null : real.describeCostLine(...args);
  }
  return { ...real, describeCostLine };
});
vi.mock('react-redux', async importOriginal => ({
  ...(await importOriginal<object>()),
  useStore: () => ({ getState: () => ({}) }),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({
    fingerprint: mocks.fingerprint,
    accountIndex: mocks.accountIndex,
  }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => ({
  useSignBitcoinTx: () => mocks.sign,
  useAddTapInternalKeysIfMissing: () => (psbt: unknown) => psbt,
  useGetAssumedZeroIndexSigningConfig: () => () => undefined,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitIndexZeroPayerNullable: () => ({
    publicKey: new Uint8Array(33).fill(2),
  }),
  useNativeSegwitAccountIndexAddressIndexZero: () => PAYMENT,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootPayer: () => () => ({
    payment: { address: ORDINALS },
    // The curve's generator point, compressed: a key a transaction can be built with.
    publicKey: hex.decode('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'),
  }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ id: mocks.networkId, chain: { bitcoin: { mode: 'mainnet' } } }),
  useCurrentNetworkId: () => mocks.networkId,
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
  useAppRequestedNetworkId: () => undefined,
}));
vi.mock('@app/store/ui/ui.hooks', () => ({
  useHasSwitchedAccounts: () => ({ hasSwitched: false }),
}));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useHasActiveInMemoryWalletSecretKey: () => mocks.isUnlocked,
}));
vi.mock('@app/store/ledger/ledger.selectors', async importOriginal => ({
  ...(await importOriginal<object>()),
  useHasLedgerKeys: () => false,
}));
vi.mock('@app/store/software-keys/software-key.selectors', async importOriginal => ({
  ...(await importOriginal<object>()),
  useActiveSoftwareKey: () => ({ id: ACCOUNT.fingerprint }),
}));
vi.mock('@shared/cat21/send-messages', async importOriginal => ({
  ...(await importOriginal<object>()),
  askTouchedAmong: async (_connect: unknown, outpoints: string[]) => {
    const freed = await mocks.freedCoins();
    return { held: new Map(), freed: new Set(outpoints.filter(outpoint => freed.has(outpoint))) };
  },
}));
vi.mock('@app/query/bitcoin/transaction/use-send-transaction', () => ({
  useSendTransaction: () => mocks.send,
  useNoteTransaction: () => mocks.note,
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentNativeSegwitUtxos: () => ({
    isLoading: false,
    isError: false,
    utxos: {
      available: mocks.coins,
      protected: [],
      outbound: [],
      inbound: [],
      dust: [],
      ...mocks.inUse,
    },
    refetchUtxos: () => mocks.fundingRead(),
    readFreshUtxos: async () => {
      await mocks.clickRead();
      return { available: mocks.coins, protected: [], outbound: [], inbound: [], dust: [] };
    },
  }),
}));
vi.mock('@app/common/cat21-orderbook/cat21-orderbook-client', async importOriginal => ({
  ...(await importOriginal<object>()),
  postBidToCat21Orderbook: vi.fn(),
}));
vi.mock('@app/common/cat21-orderbook/use-cat21-session-signer', () => ({
  useCat21SessionSigner: () => ({ ordinalsAddress: ORDINALS, signBip322: mocks.signSession }),
}));
vi.mock('@app/query/common/market-data/market-data.hooks', async () => {
  const { useSyncExternalStore } = await import('react');
  function subscribe(listener: () => void) {
    mocks.onPrice.push(listener);
    return () => void mocks.onPrice.splice(mocks.onPrice.indexOf(listener), 1);
  }
  return {
    useCryptoCurrencyMarketDataMeanAverage() {
      const dollars = useSyncExternalStore(subscribe, () => mocks.dollars);
      return dollars === null
        ? undefined
        : createMarketData(createMarketPair('BTC', 'USD'), createMoney(dollars * 100, 'USD'));
    },
  };
});
vi.mock('@app/features/cat21-confirmation/cat21-funding-notice', async importOriginal => ({
  ...(await importOriginal<object>()),
  useRuneEtchingTxids: () => ({}),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));
// The services' container is not built in this page; only a transfer reads a cat.
vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getCat21OrdApiClient: () => ({ fetchCat21: (key: string) => mocks.fetchCat21(key) }),
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
// The signing libraries do not load in jsdom; no case signs.
vi.mock('@leather.io/bitcoin', () => ({}));

beforeEach(async () => {
  mocks.ledger = null;
  mocks.connects = 0;
  mocks.request = { mode: 'autonomous', transport: 'mcp-nmh' };
  mocks.limits = () => Promise.resolve({ accounts: mocks.policy, others: 'none', toCheck: [] });
  mocks.changed.clear();
  mocks.fundingRead = () => Promise.resolve();
  mocks.coins = [];
  mocks.inUse = null;
  mocks.fingerprint = ACCOUNT.fingerprint;
  mocks.accountIndex = 0;
  mocks.networkId = 'mainnet';
  mocks.stored = { accountIndex: 0, networkId: 'mainnet' };
  mocks.isUnlocked = true;
  mocks.clickRead = () => Promise.resolve();
  mocks.dollars = null;
  hold.isReal = false;
  mocks.sign.mockReset();
  mocks.send.mockReset().mockRejectedValue(new Error('no case expects a send'));
  mocks.freedCoins = () => Promise.resolve(new Set());
  mocks.sendMessage.mockClear();
  vi.stubGlobal('chrome', {
    storage: {
      onChanged: {
        addListener: (tell: (changes: Record<string, unknown>, area: string) => void) =>
          void mocks.changed.add(tell),
        removeListener: (tell: (changes: Record<string, unknown>, area: string) => void) =>
          void mocks.changed.delete(tell),
      },
      // The wallet the window was opened with, on the account and the network that are set.
      local: {
        get: () =>
          Promise.resolve({
            'persist:root': storedRoot({ ...ACCOUNT, ...mocks.stored }),
          }),
      },
      session: {
        get: (keys: string[] | string) => {
          const all: Record<string, unknown> = {
            encryptionKey: 'session-key',
            walletUnlockId: `${walletIdOf(storedRoot())}:this unlock`,
            [`cat21-request-${REQUEST_ID}`]: {
              intent: mocks.request.bid ?? {
                recipient: RECIPIENT,
                feeRate: 5,
                mode: mocks.request.mode,
                ...(mocks.request.catId ? { catId: mocks.request.catId } : {}),
              },
              transport: mocks.request.transport,
              walletId: walletIdOf(storedRoot()),
              stashedAt: Date.now(),
            },
          };
          const wanted = Array.isArray(keys) ? keys : [keys];
          return Promise.resolve(
            Object.fromEntries(wanted.filter(key => key in all).map(key => [key, all[key]]))
          );
        },
        set: () => Promise.resolve(),
        remove: () => Promise.resolve(),
      },
    },
    runtime: {
      sendMessage: mocks.sendMessage,
      // The service worker's side of the ledger's port: it keeps the page's
      // question and answers when the test says so.
      connect: ({ name }: { name: string }) => {
        const listeners: ((message: unknown) => void)[] = [];
        const closeListeners: (() => void)[] = [];
        if (name === CAT21_SPEND_PORT) mocks.connects += 1;
        return {
          postMessage(message: unknown) {
            if (name === CAT21_LIMITS_PORT) {
              void mocks.limits().then(answer => listeners.forEach(listener => listener(answer)));
              return;
            }
            mocks.ledger = {
              name,
              request: message,
              reply: answer => listeners.forEach(listener => listener(answer)),
              close: () => closeListeners.forEach(listener => listener()),
            };
          },
          disconnect: () => undefined,
          onMessage: {
            addListener: (listener: (message: unknown) => void) => listeners.push(listener),
          },
          onDisconnect: {
            addListener: (listener: () => void) => closeListeners.push(listener),
          },
        };
      },
    },
  });
  await openStoredWallet();
});

afterEach(() => {
  cleanup();
  const { chrome: withWallet } = globalThis;
  vi.unstubAllGlobals();
  // The store writes at a time of its own, also between two tests, and in a browser without
  // the wallet of this window it would count as an old one from then on.
  vi.stubGlobal('chrome', withWallet);
});

function policy(over: Record<string, unknown> = {}) {
  mocks.policy = {
    [ACCOUNT_KEY]: {
      enabled: true,
      maxSpendPerActionSats: 100_000,
      dailyCapSats: 1_000,
      maxFeeRateSatPerVbyte: 50,
      floorPriceSatsPerCat: 1_000,
      allowedCounterparties: [RECIPIENT],
      allowedOperations: [...AGENT_OPERATION_KINDS],
      ...over,
    },
  };
}

function renderRoute(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const own = mocks.request.catId ? RouteUrls.Cat21TransferConfirm : RouteUrls.Cat21MintConfirm;
  const path = mocks.request.path ?? (mocks.request.bid ? RouteUrls.Cat21AcceptBidConfirm : own);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`${path}?cat21RequestId=${REQUEST_ID}`]}>
        <Routes>
          <Route path={path} element={<Cat21ConfirmDialogRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return client;
}

/**
 * The store tells the other windows the type of each of its actions, and nothing else, with
 * the same browser call. It opens at a time of its own, so such a message can come any time.
 */
function isOfTheStore(message: unknown) {
  return (
    typeof message === 'object' &&
    message !== null &&
    Object.keys(message).join() === 'method' &&
    'method' in message &&
    message.method === REHYDRATE
  );
}

/** What the route answered the agent: the result it posted on the result bus. */
function answers() {
  return mocks.sendMessage.mock.calls
    .map(([message]) => message)
    .filter(message => !isOfTheStore(message));
}

/** Answers the ledger's pending question inside `act`, so the route re-renders on it. */
async function answerLedger(answer: unknown) {
  await act(async () => {
    mocks.ledger?.reply(answer);
    await Promise.resolve();
  });
}

/** Closes the ledger's port without an answer, inside `act`. */
async function closeLedgerPort() {
  await act(async () => {
    mocks.ledger?.close();
    await Promise.resolve();
  });
}

/** The page asked the ledger, once, for this account's booked spend today. */
async function ledgerAsked() {
  await waitFor(() => expect(mocks.ledger).not.toBeNull());
  expect(mocks.connects).toBe(1);
  expect(mocks.ledger?.name).toBe(CAT21_SPEND_PORT);
  expect(mocks.ledger?.request).toEqual({
    source: 'cat21-spend',
    kind: 'spent-today',
    accountId: ACCOUNT_KEY,
  });
}

/**
 * The dialog is up (the stashed request is read and declared), then all
 * pending work has run. The other gates of the autoconfirm are open by the
 * mocks above (the wallet is unlocked, the funding read is not loading), so
 * what has not been answered by now waits on the ledger alone.
 */
async function everythingButTheLedgerIn() {
  await waitFor(() =>
    expect(document.querySelector('[data-testid="cat21-confirmation-approve"]')).not.toBeNull()
  );
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

describe('the Path-3 autoconfirm and today’s booked spend', () => {
  it('waits while the ledger has not answered: nothing confirmed, nothing signed', async () => {
    policy();
    renderRoute();
    await ledgerAsked();
    // The request and every other read are in; only the ledger is pending.
    await everythingButTheLedgerIn();
    expect(answers()).toEqual([]);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('answers a failed read with the ledger’s reason, and signs nothing', async () => {
    policy();
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: false, reason: 'spend-ledger-failed' });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      requestId: REQUEST_ID,
      result: {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: 'spend-ledger-not-read: spend-ledger-refused: spend-ledger-failed',
        },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it.each([
    ['the day it opens', Date.now() + 86_400_000],
    ['the earliest it can open', { atLeast: Date.now() + 86_400_000 }],
    ['no day', null],
  ])('answers a damaged ledger as the daily limit used up, with %s', async (_label, opensAt) => {
    policy();
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: false, reason: 'record-damaged', opensAt });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: {
        ok: false,
        value: { reason: 'policy-denied', detail: agentLockedDetail(opensAt) },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('answers with the caps’ refusal once the booked spend is in and leaves too little', async () => {
    // 900 of a 1 000-sat daily cap are booked; the mint's 546-sat postage
    // does not fit, so the caps refuse it, not a missing figure.
    policy();
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 900 });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: {
        ok: false,
        value: { reason: 'policy-denied', detail: 'spend-above-daily-cap: 900 + 546 > 1000' },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('a stored figure from before the dialog does not end the wait', async () => {
    // A figure already in the cache (restored, or from an earlier dialog)
    // reads 0 booked; the dialog's own read is pending and will say 900.
    policy();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['cat21-spent-today', ACCOUNT_KEY], 0);
    renderRoute(client);
    await ledgerAsked();
    await everythingButTheLedgerIn();
    expect(answers()).toEqual([]);
    await answerLedger({ ok: true, sats: 900 });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: {
        ok: false,
        value: { reason: 'policy-denied', detail: 'spend-above-daily-cap: 900 + 546 > 1000' },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('answers a port closed without an answer as a ledger not read, and signs nothing', async () => {
    // The service worker went away (restarted, or the port broke) before it
    // answered; the page reads that as a refusal (`no-answer`), never as 0.
    policy();
    renderRoute();
    await ledgerAsked();
    await closeLedgerPort();
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      requestId: REQUEST_ID,
      result: {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: 'spend-ledger-not-read: spend-ledger-refused: no-answer',
        },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('waits while a read of the ledger after the first one is in flight', async () => {
    // The fresh coin read holds the autoconfirm; meanwhile the ledger answers
    // 0, then a second read of it starts (the figure is refetched). When the
    // coin read lands, the route waits for that second read and counts from
    // what it says (900), never from the 0 it held before.
    policy();
    let releaseFunding: (() => void) | undefined;
    mocks.fundingRead = () =>
      new Promise<void>(resolve => {
        releaseFunding = resolve;
      });
    const client = renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await act(async () => {
      void client.invalidateQueries({ queryKey: ['cat21-spent-today', ACCOUNT_KEY] });
      await Promise.resolve();
    });
    await waitFor(() => expect(mocks.connects).toBe(2));
    expect(mocks.ledger?.request).toEqual({
      source: 'cat21-spend',
      kind: 'spent-today',
      accountId: ACCOUNT_KEY,
    });
    await act(async () => {
      releaseFunding?.();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(answers()).toEqual([]);
    await answerLedger({ ok: true, sats: 900 });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: {
        ok: false,
        value: { reason: 'policy-denied', detail: 'spend-above-daily-cap: 900 + 546 > 1000' },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});

describe('the spending limits, read for this dialog', () => {
  const HELD = 'cat21-confirmation-held';
  const COIN = { txid: 'aa'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };

  function noAnswer() {
    return new Promise<never>(() => undefined);
  }
  function refused() {
    return Promise.resolve({ refused: 'limits-failed' });
  }

  it('the autoconfirm waits for them, and goes by what is read', async () => {
    policy({ maxSpendPerActionSats: 200 });
    let answer: ((limits: unknown) => void) | undefined;
    mocks.limits = () => new Promise(resolve => void (answer = resolve));
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await everythingButTheLedgerIn();
    expect(answers()).toEqual([]);
    await act(async () => {
      answer?.({ accounts: mocks.policy, others: 'none', toCheck: [] });
      await Promise.resolve();
    });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: { ok: false, value: { reason: 'policy-denied' } },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it.each([
    ['are off', () => policy({ enabled: false })],
    ['are missing', () => void (mocks.policy = {})],
  ])('an agent is refused while they %s', async (_, set) => {
    set();
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: { ok: false, value: { reason: 'agent-disabled' } },
    });
  });

  it('an agent is told once that they could not be read', async () => {
    policy();
    mocks.limits = refused;
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: {
        ok: false,
        value: {
          reason: 'agent-disabled',
          detail:
            'policy-unreadable. Your spending limits could not be read, so nothing was signed. Open the limit settings and save them again.',
        },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  describe('a mint the person makes', () => {
    function approve() {
      return screen.getByTestId('cat21-confirmation-approve');
    }
    async function openMint() {
      const output = {
        indexed: true,
        sat_ranges: [[1953000000001000, 1953000000001000 + COIN.value]] satisfies [
          number,
          number,
        ][],
        address: PAYMENT,
      };
      vi.stubGlobal(
        'fetch',
        ordOutputFetch({
          [`${COIN.txid}:${COIN.vout}`]: {
            ord: { ...output, inscriptions: [], runes: {} },
            cat21Ord: { ...output, cats: [], runes: null },
          },
        })
      );
      mocks.request = { mode: 'manual', transport: 'popup' };
      mocks.coins = [COIN];
      renderRoute();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
    }

    it('Approve waits while they are read, and the window says so', async () => {
      policy();
      mocks.limits = noAnswer;
      await openMint();
      await waitFor(
        () => expect(screen.getByTestId(HELD).textContent).toBe('Checking your spending limits…'),
        { timeout: 4_000 }
      );
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(screen.queryByTestId('cat21-confirmation-try-again')).toBeNull();
    });

    it('limits that could not be read hold Approve until "Try again" has read them', async () => {
      policy();
      const read = mocks.limits;
      mocks.limits = refused;
      await openMint();
      await waitFor(
        () =>
          expect(screen.getByTestId(HELD).textContent).toBe(
            'Your spending limits could not be read. Try again.'
          ),
        { timeout: 4_000 }
      );
      expect(approve().hasAttribute('disabled')).toBe(true);
      mocks.limits = read;
      fireEvent.click(screen.getByTestId('cat21-confirmation-try-again'));
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), {
        timeout: 4_000,
      });
      expect(screen.queryByTestId(HELD)).toBeNull();
    });

    it('limits changed while the window is open are the ones that count', async () => {
      policy();
      await openMint();
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), {
        timeout: 4_000,
      });
      policy({ maxSpendPerActionSats: 200 });
      const read = vi.fn(mocks.limits);
      mocks.limits = read;
      await act(async () => {
        mocks.changed.forEach(tell => tell({ 'cat21:agent-limits': {} }, 'local'));
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      expect(read).toHaveBeenCalled();
      fireEvent.click(approve());
      await waitFor(
        () =>
          expect(screen.getByTestId('cat21-confirmation-error').textContent).toMatch(/per-action/u),
        { timeout: 4_000 }
      );
      expect(mocks.sign).not.toHaveBeenCalled();
    });
  });
});

describe('a manual mint in a wallet without the funds', () => {
  const NO_FUNDS = 'cat21-funding-notice-insufficient';
  const LIMIT = 'cat21-funding-notice-limit';

  const COIN = { txid: 'aa'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  const SMALL_COIN = { ...COIN, txid: 'bb'.repeat(32), value: 1_500 };
  const SAME_SIZED_COIN = { ...COIN, txid: 'cc'.repeat(32) };
  /** All that a mint of COIN costs, so its rest goes to the fee and the amount stays. */
  const WHOLE_COIN = { ...COIN, txid: 'dd'.repeat(32), value: 1_311 };
  const SIMULATED = { timeout: 4_000 };

  function plainOutput(value: number) {
    const output = { indexed: true, sat_ranges: ranges(value), address: PAYMENT };
    return {
      ord: { ...output, inscriptions: [], runes: {} },
      cat21Ord: { ...output, cats: [], runes: null },
    };
  }

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      ordOutputFetch({
        [`${COIN.txid}:0`]: plainOutput(COIN.value),
        [`${SMALL_COIN.txid}:0`]: plainOutput(SMALL_COIN.value),
        [`${SAME_SIZED_COIN.txid}:0`]: plainOutput(SAME_SIZED_COIN.value),
        [`${WHOLE_COIN.txid}:0`]: plainOutput(WHOLE_COIN.value),
      })
    );
  });

  /** Common sats, inside one block's subsidy. */
  function ranges(value: number): [number, number][] {
    return [[1953000000001000, 1953000000001000 + value]];
  }

  function error() {
    return screen.queryByTestId('cat21-confirmation-error');
  }

  /** The account's coins change, and the wallet reads them again. */
  async function setCoins(client: QueryClient, coins: RouteMocks['coins']) {
    mocks.coins = coins;
    await act(() => client.invalidateQueries({ queryKey: ['cat21-funding-preview'] }));
  }

  function approve() {
    return screen.getByTestId('cat21-confirmation-approve');
  }

  /** The mint's dialog, once today's booked spend is in and the missing funds are said. */
  async function openWithoutFunds() {
    mocks.request = { mode: 'manual', transport: 'popup' };
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await screen.findByTestId(NO_FUNDS, undefined, { timeout: 4_000 });
  }

  it('holds Approve and says that funds are missing', async () => {
    policy();
    await openWithoutFunds();
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('cat21-funding-notice-reason').textContent).toMatch(/Add funds/u);
    expect(screen.queryByTestId(LIMIT)).toBeNull();
  });

  it('says the limit too when the mint is over it, before any click', async () => {
    policy({ maxSpendPerActionSats: 200 });
    await openWithoutFunds();
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('cat21-funding-notice-reason').textContent).toMatch(/Add funds/u);
    expect(screen.getByTestId(LIMIT).textContent).toContain('per-action spending limit');
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('shows the whole address on hover when the limit is the list of allowed addresses', async () => {
    policy({ allowedCounterparties: [ORDINALS] });
    await openWithoutFunds();
    const limit = screen.getByTestId(LIMIT);
    expect(limit.textContent).not.toContain(RECIPIENT);
    expect(limit.getAttribute('title')).toBe(RECIPIENT);
  });

  it('"Try again" beside a failed coin read reads the coins again', async () => {
    policy();
    mocks.request = { mode: 'manual', transport: 'popup' };
    mocks.coins = [COIN];
    mocks.clickRead = vi.fn(() => Promise.reject(new Error('funding-read-failed')));
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    const tryAgain = await screen.findByTestId(
      'cat21-funding-notice-try-again',
      undefined,
      SIMULATED
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
    mocks.clickRead = () => Promise.resolve();
    fireEvent.click(tryAgain);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SIMULATED);
  }, 20_000);

  it('takes the press one second after the screen is complete, whatever the price does', async () => {
    hold.isReal = true;
    policy();
    mocks.request = { mode: 'manual', transport: 'popup' };
    mocks.coins = [COIN];
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SIMULATED);
    for (const dollars of [100_000, 200_000]) {
      const before = document.body.textContent;
      act(() => {
        mocks.dollars = dollars;
        mocks.onPrice.forEach(listener => listener());
      });
      expect(document.body.textContent).not.toBe(before);
      expect(approve().hasAttribute('disabled')).toBe(false);
    }
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(approve().hasAttribute('disabled')).toBe(true);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SIMULATED);
  }, 20_000);

  /** The coin that pays, as the details of the cost name it. */
  function payingCoin() {
    if (!screen.queryByTestId('cat21-cost-details'))
      fireEvent.click(screen.getByTestId('cat21-cost-details-toggle'));
    return screen.getByTestId('cat21-cost-paid-from').title;
  }

  it.each([
    ['another amount', SMALL_COIN, false],
    ['another fee in the same amount', WHOLE_COIN, true],
    ['another coin for the same amount', SAME_SIZED_COIN, true],
  ])(
    'begins the second again with %s, also on the way back',
    async (_, coin, isLabelKept) => {
      hold.isReal = true;
      policy();
      mocks.request = { mode: 'manual', transport: 'popup' };
      mocks.coins = [COIN];
      const client = renderRoute();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SIMULATED);
      // The way back is to a coin that was read before.
      for (const next of [coin, COIN]) {
        const label = approve().textContent;
        await setCoins(client, [next]);
        await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(true), SIMULATED);
        await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SIMULATED);
        expect(payingCoin()).toBe(`${next.txid}:0`);
        expect(hold.shown).toContain(next.txid);
        expect(approve().textContent === label).toBe(isLabelKept);
      }
    },
    20_000
  );

  /** A click fails, then the coins go, so the box stands beside that click's refusal. */
  async function refuseThenLoseFunds(
    refusal: RegExp,
    clickRead: RouteMocks['clickRead'] = () => Promise.resolve()
  ) {
    mocks.request = { mode: 'manual', transport: 'popup' };
    mocks.coins = [COIN];
    const client = renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SIMULATED);
    mocks.clickRead = clickRead;
    fireEvent.click(approve());
    await waitFor(() => expect(error()?.textContent).toMatch(refusal), SIMULATED);
    mocks.clickRead = () => Promise.resolve();
    await setCoins(client, []);
    await screen.findByTestId(NO_FUNDS, undefined, SIMULATED);
    expect(approve().hasAttribute('disabled')).toBe(true);
    return client;
  }

  it('keeps the box beside an error that says something else, and both go once funds are there', async () => {
    policy();
    const client = await refuseThenLoseFunds(/could not be read/u, () =>
      Promise.reject(new Error('funding-read-failed'))
    );
    expect(error()?.textContent).toMatch(/could not be read/u);

    await setCoins(client, [COIN]);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SIMULATED);
    expect(screen.queryByTestId(NO_FUNDS)).toBeNull();
    expect(error()).toBeNull();
  }, 20_000);

  it('drops the error for the limit the box names, and a click is open again once funds are there', async () => {
    policy({ maxSpendPerActionSats: 200 });
    const client = await refuseThenLoseFunds(/per-action spending limit/u);
    expect(screen.getByTestId(LIMIT).textContent).toContain('per-action spending limit');
    expect(error()).toBeNull();

    await setCoins(client, [COIN]);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SIMULATED);
    fireEvent.click(approve());
    await waitFor(() => expect(error()?.textContent).toMatch(/per-action/u), SIMULATED);
    expect(mocks.sign).not.toHaveBeenCalled();
  }, 20_000);

  it('drops the error of a click that found no funds', async () => {
    policy();
    mocks.request = { mode: 'manual', transport: 'popup' };
    mocks.coins = [COIN];
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SIMULATED);
    mocks.coins = [];
    fireEvent.click(approve());
    await screen.findByTestId(NO_FUNDS, undefined, SIMULATED);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(true));
    expect(error()).toBeNull();
    expect(mocks.sign).not.toHaveBeenCalled();
  }, 20_000);
});

/**
 * "Check again" on a coin's card and a click refused for its confirmation read
 * the coins once more. What was ticked before counts for nothing, also when the
 * same request comes back. An accepted bid has a box too, but spends no funding
 * coin and so has no "Check again".
 */
describe('a tick before the coins are read again', () => {
  const CAT_ID = 'cc'.repeat(32);
  const INSCRIPTION = `${'dd'.repeat(32)}i0`;
  const SECOND = `${'ee'.repeat(32)}i0`;
  const INSCRIBED = { txid: 'aa'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  const CLEAN = { txid: 'ab'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  const SECOND_CLEAN = { ...CLEAN, txid: '99'.repeat(32) };
  const UNREAD = { txid: 'bb'.repeat(32), vout: 1, value: 50_000, address: PAYMENT };
  const SETTLED = { timeout: 8_000 };

  /** What both indexes answer for a coin: common sats, with the inscriptions and cats given. */
  function answersFor(
    value: number,
    address: string,
    inscriptions: string[],
    cats: string[],
    runes: string[] = []
  ) {
    const amount = { amount: 2500, divisibility: 0, symbol: null };
    const output = {
      indexed: true,
      sat_ranges: [[1953000000001000, 1953000000001000 + value]] satisfies [number, number][],
      address,
    };
    return {
      ord: {
        ...output,
        inscriptions,
        runes: Object.fromEntries(runes.map(rune => [rune, amount])),
      },
      cat21Ord: { ...output, cats, runes: null },
    };
  }

  /** The inscriptions on the cat's coin, as the indexes answer it now. */
  let onCatCoin: string[] = [];
  /** The runes on it. */
  let runesOnCatCoin: string[] = [];
  /** Whether the indexes answer for the cat's coin. */
  let isCatCoinRead = true;
  /** How often they were asked about it. */
  let catCoinReads = 0;

  function box() {
    return screen.findByTestId('cat21-asset-consent-checkbox', undefined, SETTLED);
  }
  function approve() {
    return screen.getByTestId('cat21-confirmation-approve');
  }

  beforeEach(() => {
    policy();
    onCatCoin = [INSCRIPTION];
    runesOnCatCoin = [];
    isCatCoinRead = true;
    catCoinReads = 0;
    mocks.fetchCat21 = key =>
      Promise.resolve({
        id: key,
        number: 21,
        satpoint: `${CAT_ID}:0:0`,
        address: ORDINALS,
        value: 546,
      });
    vi.stubGlobal('fetch', (input: string) => {
      if (decodeURIComponent(input).includes(`/output/${CAT_ID}:0`)) {
        catCoinReads += 1;
        if (!isCatCoinRead) return Promise.resolve(new Response('', { status: 503 }));
      }
      const outputs = ordOutputFetch({
        [`${INSCRIBED.txid}:0`]: answersFor(INSCRIBED.value, PAYMENT, [INSCRIPTION], []),
        [`${CLEAN.txid}:0`]: answersFor(CLEAN.value, PAYMENT, [], []),
        [`${SECOND_CLEAN.txid}:0`]: answersFor(SECOND_CLEAN.value, PAYMENT, [], []),
        [`${CAT_ID}:0`]: answersFor(546, ORDINALS, onCatCoin, [`${CAT_ID}i0`], runesOnCatCoin),
      });
      // Where each lies: on the first sat of its coin, beside a cat on another sat.
      const records = new Map([
        [
          `/inscription/${INSCRIPTION}`,
          {
            id: INSCRIPTION,
            number: 7,
            satpoint: mocks.request.catId ? `${CAT_ID}:0:100` : `${INSCRIBED.txid}:0:0`,
          },
        ],
        [`/inscription/${SECOND}`, { id: SECOND, number: 8, satpoint: `${CAT_ID}:0:200` }],
        [`/inscription/${CAT_ID}i0`, { id: `${CAT_ID}i0`, number: 21, satpoint: `${CAT_ID}:0:0` }],
      ]);
      const record = records.get(new URL(input).pathname);
      if (!record) return outputs(input);
      return Promise.resolve(
        new Response(JSON.stringify(record), {
          headers: { 'content-type': 'application/json' },
        })
      );
    });
  });

  /** A buyer's bid for the cat, as the seller's window gets it. */
  function bidToAccept(over: Record<string, unknown> = {}) {
    function scriptOf(address: string) {
      return btc.OutScript.encode(btc.Address(btc.NETWORK).decode(address));
    }
    const bid = new btc.Transaction({ lockTime: 21 });
    bid.addInput({
      txid: CAT_ID,
      index: 0,
      witnessUtxo: { script: scriptOf(ORDINALS), amount: 546n },
    });
    bid.addInput({
      txid: 'ab'.repeat(32),
      index: 1,
      witnessUtxo: { script: scriptOf(RECIPIENT), amount: 200_000n },
    });
    bid.addOutputAddress(RECIPIENT, 546n, btc.NETWORK);
    // The price and what the seller's coin held.
    bid.addOutputAddress(PAYMENT, 100_546n, btc.NETWORK);
    // The buyer's input is final, set last: it freezes the outputs.
    bid.updateInput(1, {
      finalScriptWitness: [new Uint8Array([0x30, 0x01]), new Uint8Array(33)],
    });
    return {
      mode: 'manual',
      bidPsbt: hex.encode(bid.toPSBT()),
      expectedCatId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      expectedPriceSats: 100_000,
      expectedSellerUtxo: { txid: CAT_ID, vout: 0 },
      ...over,
    };
  }

  const dialogs: [string, string | undefined, RouteMocks['coins']][] = [
    ['a mint on a coin whose inscription goes along', undefined, [INSCRIBED, UNREAD]],
    ['a transfer of a cat whose coin carries an inscription', CAT_ID, [CLEAN, UNREAD]],
  ];
  it.each(dialogs)(
    'counts for nothing in %s',
    async (_, catId, coins) => {
      mocks.request = { mode: 'manual', transport: 'popup', catId };
      mocks.coins = coins;
      renderRoute();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
      fireEvent.click(await box());
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: /details/iu }));
      fireEvent.click(await screen.findByTestId('cat21-cost-change-coin'));
      fireEvent.click(screen.getByTestId('cat21-funding-picker-scan'));
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(true));
      await waitFor(
        () => expect(screen.queryByTestId('cat21-funding-picker')).not.toBeNull(),
        SETTLED
      );
      expect(await box()).toHaveProperty('checked', false);
      expect(approve().hasAttribute('disabled')).toBe(true);
      fireEvent.click(await box());
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      expect(mocks.sign).not.toHaveBeenCalled();
    },
    30_000
  );

  const SIGNED_BEFORE =
    'This wallet already signed another transaction with this coin. Only one of the two can go through.';
  it.each<[string, string | undefined, string | null, string | null]>([
    ['a mint paid with it', undefined, `${CLEAN.txid}:0`, SIGNED_BEFORE],
    ['a transfer paid with it', CAT_ID, `${CLEAN.txid}:0`, SIGNED_BEFORE],
    ['a transfer of the cat on it', CAT_ID, `${CAT_ID}:0`, SIGNED_BEFORE],
    ['a mint paid with another coin', undefined, `${UNREAD.txid}:1`, null],
  ])(
    'a coin signed for before is named without a box, and Approve waits for it: %s',
    async (_, catId, freed, note) => {
      onCatCoin = [];
      mocks.request = { mode: 'manual', transport: 'popup', catId };
      mocks.coins = [CLEAN];
      const read = Promise.withResolvers<Set<string>>();
      mocks.freedCoins = () => read.promise;
      renderRoute();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
      await screen.findByTestId('cat21-cost-line', undefined, SETTLED);
      expect(approve().hasAttribute('disabled')).toBe(true);
      await act(async () => {
        read.resolve(new Set(freed ? [freed] : []));
        await read.promise;
      });
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
      expect(screen.queryByTestId('signed-before')?.textContent ?? null).toBe(note);
      expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    },
    30_000
  );

  it('counts for nothing after a refused click, when its request comes back', async () => {
    mocks.request = { mode: 'manual', transport: 'popup', catId: CAT_ID };
    mocks.coins = [CLEAN];
    const client = renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    fireEvent.click(await box());
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    onCatCoin = [INSCRIPTION, SECOND];
    fireEvent.click(approve());
    await screen.findByTestId('cat21-consent-refusal', undefined, SETTLED);
    await waitFor(() => expect(document.body.textContent).toContain(SECOND), SETTLED);
    onCatCoin = [INSCRIPTION];
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['cat21-cat-unit'] });
      await client.invalidateQueries({ queryKey: ['cat21-funding-preview'] });
    });
    await waitFor(() => expect(document.body.textContent).not.toContain(SECOND), SETTLED);
    expect(await box()).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(mocks.sign).not.toHaveBeenCalled();
  }, 30_000);

  it('counts for nothing after a refused click on a bid to accept, when its request comes back', async () => {
    onCatCoin = [];
    runesOnCatCoin = ['UNCOMMON•GOODS'];
    mocks.request = {
      mode: 'manual',
      transport: 'popup',
      bid: bidToAccept(),
    };
    const client = renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    fireEvent.click(await box());
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    runesOnCatCoin = ['UNCOMMON•GOODS', 'SECOND•RUNE'];
    fireEvent.click(approve());
    await screen.findByTestId('cat21-consent-refusal', undefined, SETTLED);
    await waitFor(() => expect(document.body.textContent).toContain('SECOND•RUNE'), SETTLED);
    runesOnCatCoin = ['UNCOMMON•GOODS'];
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['cat21-cat-unit'] });
      await client.invalidateQueries({ queryKey: ['cat21-accept-consent-request'] });
    });
    await waitFor(() => expect(document.body.textContent).not.toContain('SECOND•RUNE'), SETTLED);
    expect(await box()).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(mocks.sign).not.toHaveBeenCalled();
  }, 30_000);

  const catCoinActions: [string, () => Partial<RouteMocks['request']>][] = [
    ['a transfer', () => ({ catId: CAT_ID })],
    ['a bid to accept', () => ({ bid: bidToAccept() })],
  ];
  describe.each(catCoinActions)('%s of a coin that could not be checked', (_name, request) => {
    /** The window with the tick set. */
    async function openTicked() {
      policy({ dailyCapSats: 1_000_000 });
      onCatCoin = [];
      isCatCoinRead = false;
      mocks.request = { mode: 'manual', transport: 'popup', ...request() };
      mocks.coins = [CLEAN];
      renderRoute();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
      fireEvent.click(await box());
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    }
    function tryAgain() {
      return screen.getByTestId('cat21-cat-unit-try-again');
    }

    it('is read at "Try again", and needs no tick once the coin is known', async () => {
      await openTicked();
      isCatCoinRead = true;
      const reads = catCoinReads;
      fireEvent.click(tryAgain());
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(true));
      await screen.findByTestId('cat21-cat-unit-moves', undefined, SETTLED);
      expect(catCoinReads).toBeGreaterThan(reads);
      expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
      expect(screen.queryByTestId('cat21-cat-unit-try-again')).toBeNull();
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
      expect(mocks.sign).not.toHaveBeenCalled();
    }, 30_000);

    it('takes the tick away at "Try again" that gets no answer', async () => {
      await openTicked();
      const reads = catCoinReads;
      fireEvent.click(tryAgain());
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(true));
      await waitFor(() => expect(catCoinReads).toBeGreaterThan(reads), SETTLED);
      expect(await box()).toHaveProperty('checked', false);
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(tryAgain().textContent).toBe('Try again');
      fireEvent.click(await box());
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      expect(mocks.sign).not.toHaveBeenCalled();
    }, 30_000);

    it('is not read again while the approval runs', async () => {
      await openTicked();
      const read = Promise.withResolvers<void>();
      mocks.clickRead = () => read.promise;
      mocks.sign.mockReturnValue(new Promise(() => undefined));
      fireEvent.click(approve());
      await waitFor(() =>
        expect(screen.getByTestId('cat21-confirmation-reject').hasAttribute('disabled')).toBe(true)
      );
      expect(screen.queryByTestId('cat21-cat-unit-try-again')).toBeNull();
      read.resolve();
    }, 30_000);
  });

  it('a transfer says that it checks the coins, and then shows the box by itself', async () => {
    onCatCoin = [];
    isCatCoinRead = false;
    mocks.request = { mode: 'manual', transport: 'popup', catId: CAT_ID };
    mocks.coins = [CLEAN];
    const coinsRead = Promise.withResolvers<void>();
    mocks.fundingRead = () => coinsRead.promise;
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await screen.findByTestId('cat21-cat-unit-try-again', undefined, SETTLED);
    expect(screen.getByTestId('cat21-funding-notice-checking').textContent).toBe(
      'Checking that this action won’t spend a coin carrying an asset…'
    );
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(true);

    coinsRead.resolve();
    expect(await box()).toHaveProperty('checked', false);
    expect(screen.queryByTestId('cat21-funding-notice-checking')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(true);
    fireEvent.click(await box());
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
  }, 30_000);

  it('a coin that was checked has no "Try again" beside its tick', async () => {
    mocks.request = { mode: 'manual', transport: 'popup', catId: CAT_ID };
    mocks.coins = [CLEAN];
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    expect(await box()).toHaveProperty('checked', false);
    expect(screen.queryByTestId('cat21-cat-unit-try-again')).toBeNull();
  }, 30_000);

  /** A bid on the cat, as the buyer's window gets it. */
  function bidForTheCat() {
    return {
      path: RouteUrls.Cat21BuyConfirm,
      bid: {
        mode: 'manual',
        catId: CAT_ID,
        catNumber: 21,
        bidSats: 21_000,
        sellerPaymentAddress: RECIPIENT,
        feeRate: 5,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
      },
    };
  }

  /** An offer to sell the cat, as the seller's window gets it. */
  function askForTheCat() {
    return {
      path: RouteUrls.Cat21CreateAskConfirm,
      bid: {
        mode: 'manual',
        catId: CAT_ID,
        priceSats: 100_000,
        paymentAddress: PAYMENT,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
      },
    };
  }

  const onDamaged: [string, () => Partial<RouteMocks['request']>, boolean][] = [
    ['a mint', () => ({}), true],
    ['a transfer', () => ({ catId: CAT_ID }), true],
    ['a bid', bidForTheCat, true],
    ['a bid to accept', () => ({ bid: bidToAccept() }), true],
    ['an ask', askForTheCat, false],
  ];
  describe.each(onDamaged)('%s while the spend ledger is damaged', (_, request, isHeld) => {
    // So far ahead that the sentence names its year, whatever day the test runs on.
    const OPENS_AT = Date.UTC(2099, 0, 3);
    async function open(transport: 'mcp-nmh' | 'popup', opensAt: OpensAt = OPENS_AT) {
      policy({ dailyCapSats: 1_000_000, allowedCounterparties: [] });
      onCatCoin = [];
      mocks.request = { mode: 'manual', transport, ...request() };
      mocks.coins = [CLEAN];
      renderRoute();
      await ledgerAsked();
      await answerLedger({ ok: false, reason: 'record-damaged', opensAt });
      await screen.findByTestId('cat21-confirmation-approve', undefined, SETTLED);
    }
    function isApproveOn() {
      return !approve().hasAttribute('disabled');
    }

    it('a person', async () => {
      await open('popup');
      if (isHeld) {
        const tick = await screen.findByTestId('cat21-unchecked-day-checkbox', undefined, SETTLED);
        expect(isApproveOn()).toBe(false);
        fireEvent.click(tick);
      }
      await waitFor(() => expect(isApproveOn()).toBe(true), SETTLED);
      expect(screen.queryByTestId('cat21-unchecked-day-notice') !== null).toBe(isHeld);
    }, 30_000);

    it.each([
      [
        'with the day it opens',
        OPENS_AT,
        "spend-above-daily-cap: The wallet's record of what was spent is damaged. Agent spending is locked until 3 January 2099, 00:00 (UTC).",
      ],
      [
        'with the earliest it can',
        { atLeast: OPENS_AT },
        "spend-above-daily-cap: The wallet's record of what was spent is damaged. Agent spending is locked at least until 3 January 2099, 00:00 (UTC). Trying again before then does not help.",
      ],
      [
        'with no day to name',
        null,
        "spend-above-daily-cap: The wallet's record of what was spent is damaged, and a new one could not be stored yet, so nothing was signed.",
      ],
    ])(
      'an agent, %s: "Cancel" answers it with the lock',
      async (_label, opensAt, detail) => {
        await open('mcp-nmh', opensAt);
        expect(screen.queryByTestId('cat21-unchecked-day-notice')).toBeNull();
        if (!isHeld) {
          await waitFor(() => expect(isApproveOn()).toBe(true), SETTLED);
          return;
        }
        await screen.findByTestId(/^cat21-(cost|proceeds)-details-toggle$/u, undefined, SETTLED);
        expect(screen.getByTestId('cat21-confirmation-held').textContent).toBe(
          agentWindowLockedSentence(opensAt)
        );
        expect(isApproveOn()).toBe(false);
        fireEvent.click(screen.getByTestId('cat21-confirmation-reject'));
        expect(answers()).toEqual([
          {
            source: 'cat21-result-bus',
            requestId: REQUEST_ID,
            result: { ok: false, value: { reason: 'policy-denied', detail } },
          },
        ]);
      },
      30_000
    );
  });

  it('the tick for a damaged ledger is for the account it was set in', async () => {
    onTestFinished(() => void (mocks.accountIndex = 0));
    policy({ dailyCapSats: 1_000_000 });
    mocks.policy = { ...mocks.policy, 'f00dbabe:1': mocks.policy[ACCOUNT_KEY] };
    onCatCoin = [];
    mocks.request = { mode: 'manual', transport: 'popup' };
    mocks.coins = [CLEAN];
    const client = renderRoute();
    await ledgerAsked();
    const damaged = { ok: false, reason: 'record-damaged', opensAt: null };
    await answerLedger(damaged);
    fireEvent.click(await screen.findByTestId('cat21-unchecked-day-checkbox'));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
    mocks.accountIndex = 1;
    void client.invalidateQueries({ queryKey: ['cat21-spent-today'] });
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ accountId: 'f00dbabe:1' }));
    await answerLedger(damaged);
    expect(await screen.findByTestId('cat21-unchecked-day-checkbox')).toHaveProperty(
      'checked',
      false
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
  }, 30_000);

  /** Waits without the faked interval. */
  async function until(check: () => boolean) {
    const end = Date.now() + SETTLED.timeout;
    while (!check() && Date.now() < end)
      await act(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
    expect(check()).toBe(true);
  }
  function shown(testId: string) {
    return screen.queryByTestId(testId) !== null;
  }

  /** The person's "Cancel" is on, and the request is answered once. */
  function expectCancelWorks() {
    const cancel = screen.getByTestId('cat21-confirmation-reject');
    expect(cancel.hasAttribute('disabled')).toBe(false);
    fireEvent.click(cancel);
    expect(answers()).toEqual([
      expect.objectContaining({
        result: { ok: false, value: expect.objectContaining({ detail: 'user-rejected' }) },
      }),
    ]);
    expect(mocks.sign).not.toHaveBeenCalled();
  }

  it('a bid whose only coin is held by an earlier one says why and when to try again', async () => {
    policy({ dailyCapSats: 1_000_000 });
    onCatCoin = [];
    mocks.request = { mode: 'manual', transport: 'popup', ...bidForTheCat() };
    mocks.inUse = { held: 'unclear', heldCoins: [CLEAN] };
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(
      () =>
        expect(screen.getByTestId('cat21-funding-notice-reason').textContent).toBe(
          'Some of your coins may already be used by an earlier transaction. Try again in about 10 minutes.'
        ),
      SETTLED
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
  }, 30_000);

  const priced: [string, () => Partial<RouteMocks['request']>][] = [
    ['a mint', () => ({})],
    ['a transfer', () => ({ catId: CAT_ID })],
    ['a bid', bidForTheCat],
  ];
  it.each(priced)(
    '%s without its cost line: Approve is off, the window says why, Cancel works',
    async (_name, request) => {
      mocks.isCostLineLeftOut = true;
      onTestFinished(() => void (mocks.isCostLineLeftOut = false));
      policy({ dailyCapSats: 1_000_000 });
      onCatCoin = [];
      mocks.request = { mode: 'manual', transport: 'popup', ...request() };
      mocks.coins = [CLEAN];
      renderRoute();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
      const held = await screen.findByTestId('cat21-confirmation-held', undefined, SETTLED);
      expect(held.textContent).toMatch(/^What this costs could not be worked out/u);
      expect(approve().hasAttribute('disabled')).toBe(true);
      expectCancelWorks();
    },
    30_000
  );

  it.each([
    ['by itself', 'a transfer', () => ({ catId: CAT_ID })],
    ['at "Try again"', 'a transfer', () => ({ catId: CAT_ID })],
    ['by itself', 'a bid', bidForTheCat],
    ['at "Try again"', 'a bid', bidForTheCat],
  ] as const)(
    'a cat that could not be read is read again %s, for %s: first the fee, then Approve',
    async (how, _action, request) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      onTestFinished(() => void vi.useRealTimers());
      policy({ dailyCapSats: 1_000_000 });
      onCatCoin = [];
      mocks.request = { mode: 'manual', transport: 'popup', ...request() };
      mocks.coins = [CLEAN];
      const readable = mocks.fetchCat21;
      mocks.fetchCat21 = () => Promise.reject(new Error('HTTP 503'));
      renderRoute();
      await until(() => mocks.ledger !== null);
      await answerLedger({ ok: true, sats: 0 });
      await until(() => shown('cat21-funding-notice-try-again'));
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(shown('cat21-cost-line')).toBe(false);
      expect(screen.getByTestId('cat21-funding-notice-reason').textContent).not.toBe('');
      expect(screen.getByTestId('cat21-confirmation-reject').hasAttribute('disabled')).toBe(false);

      mocks.fetchCat21 = readable;
      if (how === 'by itself') act(() => void vi.advanceTimersByTime(readAgainInterval));
      else fireEvent.click(screen.getByTestId('cat21-funding-notice-try-again'));
      await until(() => shown('cat21-cost-line'));
      await until(() => !approve().hasAttribute('disabled'));
      expect(shown('cat21-funding-notice-try-again')).toBe(false);
      expectCancelWorks();
    },
    30_000
  );

  it.each(['by itself', 'at "Try again"'])(
    'a sale whose cat could not be read is read again %s: first what the person receives, then Approve',
    async how => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      onTestFinished(() => void vi.useRealTimers());
      onCatCoin = [];
      mocks.request = {
        mode: 'manual',
        transport: 'popup',
        path: RouteUrls.Cat21CreateAskConfirm,
        bid: {
          mode: 'manual',
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          priceSats: 21_000,
          paymentAddress: PAYMENT,
        },
      };
      const readable = mocks.fetchCat21;
      const read = Promise.withResolvers<unknown>();
      mocks.fetchCat21 = () => read.promise;
      renderRoute();
      await until(() => shown('cat21-confirmation-approve'));
      expect(approve().hasAttribute('disabled')).toBe(true);

      read.reject(new Error('HTTP 503'));
      await until(() => shown('cat21-confirmation-held'));
      expect(screen.getByTestId('cat21-confirmation-held').textContent).toBe(
        'What you receive is not known yet, because the cat could not be read. This window tries again by itself, so you can leave it open.'
      );
      expect(approve().hasAttribute('disabled')).toBe(true);

      mocks.fetchCat21 = readable;
      if (how === 'by itself') act(() => void vi.advanceTimersByTime(readAgainInterval));
      else fireEvent.click(screen.getByTestId('cat21-confirmation-try-again'));
      await until(() => !approve().hasAttribute('disabled'));
      expect(approve().textContent).toMatch(/^List for 21\s000\ssat$/u);
      expect(hold.shown).toMatch(/totalSats\W+21000\b/u);
      expect(shown('cat21-confirmation-held')).toBe(false);
      expectCancelWorks();
    },
    30_000
  );

  it('a bid that pays less than asked: Approve is off, the window says why, Cancel works', async () => {
    onCatCoin = [];
    mocks.request = {
      mode: 'manual',
      transport: 'popup',
      bid: bidToAccept({ expectedPriceSats: 100_001 }),
    };
    renderRoute();
    const held = await screen.findByTestId('cat21-confirmation-held', undefined, SETTLED);
    expect(held.textContent).toBe('The price does not match the bid. Refresh and try again.');
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(screen.queryByTestId('cat21-confirmation-try-again')).toBeNull();
    expectCancelWorks();
  });

  const windows: [string, () => Partial<RouteMocks['request']>][] = [
    ['a mint', () => ({})],
    ['a transfer', () => ({ catId: CAT_ID })],
    [
      'a bid',
      () => ({
        ...bidForTheCat(),
      }),
    ],
    ['a bid to accept', () => ({ bid: bidToAccept() })],
  ];
  it.each(windows)(
    '%s that is not as shown: the window and the agent read the same sentence',
    async (_name, request) => {
      policy({ dailyCapSats: 1_000_000 });
      onCatCoin = [];
      mocks.request = { mode: 'manual', transport: 'mcp-nmh', ...request() };
      mocks.coins = [CLEAN];
      const { assertSignedAsShown: compare } =
        await vi.importActual<typeof import('./signed-as-shown')>('./signed-as-shown');
      vi.mocked(assertSignedAsShown).mockImplementationOnce((psbt, _shown, context) =>
        compare(psbt, null, context)
      );
      renderRoute();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
      fireEvent.click(approve());
      const sentence =
        'What would be signed is not what the confirm window shows, so nothing was signed or sent. Close the window and start again.';
      const shown = await screen.findByTestId('cat21-confirmation-error', undefined, SETTLED);
      expect(shown.textContent).toBe(sentence);
      expect(answers()).toEqual([
        expect.objectContaining({
          result: {
            ok: false,
            value: expect.objectContaining({ detail: expect.stringContaining(sentence) }),
          },
        }),
      ]);
      // The ledger was asked for the day's spend alone: nothing was booked.
      expect(mocks.connects).toBe(1);
      expect(mocks.sign).not.toHaveBeenCalled();
    },
    30_000
  );

  describe('goes with the account and the network it was made for', () => {
    interface Made {
      path: string;
      intent: Record<string, unknown>;
    }
    const mint: Made = {
      path: RouteUrls.Cat21MintConfirm,
      intent: { recipient: RECIPIENT, feeRate: 5, mode: 'manual' },
    };
    const transfer: Made = {
      path: RouteUrls.Cat21TransferConfirm,
      intent: { ...mint.intent, catId: CAT_ID },
    };
    const ask: Made = {
      path: RouteUrls.Cat21CreateAskConfirm,
      intent: {
        mode: 'manual',
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        priceSats: 21_000,
        paymentAddress: PAYMENT,
      },
    };
    /** What is signed: the coins spent, and what each output pays. */
    interface Signed {
      spends: string[];
      pays: [string, unknown][];
    }
    const catCoin = `${CAT_ID}:0`;
    const ownCoin = `${CLEAN.txid}:0`;
    const change: [string, unknown] = [PAYMENT, expect.any(Number)];
    const made: [string, () => Made, Signed | null][] = [
      ['a mint', () => mint, { spends: [ownCoin], pays: [[RECIPIENT, 546], change] }],
      [
        'a transfer',
        () => transfer,
        { spends: [catCoin, ownCoin], pays: [[RECIPIENT, 546], change] },
      ],
      [
        'a bid',
        () => ({ path: bidForTheCat().path, intent: bidForTheCat().bid }),
        {
          spends: [catCoin, ownCoin],
          pays: [[ORDINALS, 546], [RECIPIENT, 21_546], change],
        },
      ],
      // Its publication spends nothing.
      ['an ask', () => ask, null],
      [
        'a bid to accept',
        () => ({ path: RouteUrls.Cat21AcceptBidConfirm, intent: bidToAccept() }),
        {
          spends: [catCoin, `${CLEAN.txid}:1`],
          pays: [
            [RECIPIENT, 546],
            [PAYMENT, 100_546],
          ],
        },
      ],
    ];
    const changes: [string, () => void][] = [
      ['account', () => void (mocks.accountIndex = 1)],
      ['key', () => void (mocks.fingerprint = 'aabbccdd')],
      ['network', () => void (mocks.networkId = 'testnet4')],
    ];

    beforeEach(() => {
      policy({ dailyCapSats: 1_000_000, maxSpendPerActionSats: 1_000_000 });
      // The same limits everywhere, so none of them is what holds another account.
      const limits = mocks.policy[ACCOUNT_KEY];
      mocks.policy['f00dbabe:1'] = limits;
      mocks.policy['aabbccdd:0'] = limits;
      onCatCoin = [];
      mocks.coins = [CLEAN];
    });

    /** Opens a window; the function it returns shows it again on what is set by then. */
    function open(path: string, entry: string | { pathname: string; state: object }) {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      function page() {
        return (
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[entry]}>
              <Routes>
                <Route path={path} element={<Cat21ConfirmDialogRoute />} />
              </Routes>
            </MemoryRouter>
          </QueryClientProvider>
        );
      }
      const { rerender } = render(page());
      return () => act(() => rerender(page()));
    }
    /** As a page of the wallet opens it. */
    function openMade({ path, intent }: Made, state: object = { madeFor: MADE_FOR }) {
      return open(path, { pathname: path, state: { intent, ...state } });
    }
    /** As a request from outside the wallet opens it. */
    function openRequest() {
      return open(mint.path, `${mint.path}?cat21RequestId=${REQUEST_ID}`);
    }
    async function answerDaysSpend() {
      await waitFor(() => expect(mocks.ledger).not.toBeNull());
      await answerLedger({ ok: true, sats: 0 });
    }
    async function approvable() {
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
    }
    function backOnTheFirst() {
      mocks.fingerprint = ACCOUNT.fingerprint;
      mocks.accountIndex = 0;
      mocks.networkId = 'mainnet';
    }
    function held() {
      return screen.queryByTestId('cat21-confirmation-held')?.textContent;
    }
    /** What the ledger is asked to book, the transaction that would be signed. */
    async function toSign(): Promise<Signed> {
      await waitFor(
        () => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }),
        SETTLED
      );
      const [psbt] = vi.mocked(assertSignedAsShown).mock.lastCall ?? [];
      if (!psbt) throw new Error('nothing was compared');
      expect(mocks.ledger?.request).toMatchObject({ psbtHex: hex.encode(psbt) });
      const tx = btc.Transaction.fromPSBT(psbt);
      return {
        spends: Array.from({ length: tx.inputsLength }, (_, at) => {
          const { txid, index } = tx.getInput(at);
          return `${hex.encode(txid ?? new Uint8Array())}:${index}`;
        }),
        pays: Array.from({ length: tx.outputsLength }, (_, at) => {
          const { script, amount } = tx.getOutput(at);
          const address = btc.Address().encode(btc.OutScript.decode(script ?? new Uint8Array()));
          return [address, Number(amount)];
        }),
      };
    }
    /** The coin of every other account and network. */
    const OTHERS = { ...CLEAN, txid: '77'.repeat(32), value: 900_000 };

    it.each(
      made.flatMap(([name, action, signed]) =>
        changes.map(([what, switchTo]) => [name, what, action, signed, switchTo] as const)
      )
    )(
      '%s: on another %s nothing is worked out or signed',
      async (_name, _what, action, signed, switchTo) => {
        vi.mocked(assertSignedAsShown).mockClear();
        const coinReads = vi.spyOn(mocks, 'clickRead');
        const contentReads = vi.spyOn(globalThis, 'fetch');
        const show = openMade(action());
        await answerDaysSpend();
        await approvable();
        coinReads.mockClear();
        switchTo();
        mocks.coins = [OTHERS];
        show();
        await answerLedger({ ok: true, sats: 0 });
        expect(held()).toBe(otherOwnerText);
        expect(approve().hasAttribute('disabled')).toBe(true);
        expect(screen.queryByTestId('cat21-cost-line')).toBeNull();
        expect(screen.queryByTestId('cat21-confirmation-error')).toBeNull();
        fireEvent.click(approve());
        await everythingButTheLedgerIn();
        // None of its coins is read, looked into or built with.
        expect(coinReads).not.toHaveBeenCalled();
        expect(contentReads.mock.calls.map(String).join()).not.toContain(OTHERS.txid);
        expect(assertSignedAsShown).not.toHaveBeenCalled();
        expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
        expect(mocks.sign).not.toHaveBeenCalled();

        backOnTheFirst();
        mocks.coins = [CLEAN];
        show();
        await answerLedger({ ok: true, sats: 0 });
        await approvable();
        expect(held()).toBeUndefined();
        if (!signed) return;
        fireEvent.click(approve());
        expect(await toSign()).toEqual(signed);
        await answerLedger({ ok: false, reason: 'spend-ledger-failed' });
        expect(mocks.sign).not.toHaveBeenCalled();
      },
      30_000
    );

    it('one that does not say what it was made for is held', async () => {
      openMade(mint, {});
      await answerDaysSpend();
      await waitFor(() => expect(held()).toBe(otherOwnerText));
      expect(approve().hasAttribute('disabled')).toBe(true);
    });

    it('a confirmation counts for nothing after another account, also back on the first one', async () => {
      onCatCoin = [INSCRIPTION];
      // The index then says that it lies on the cat's coin.
      mocks.request = { mode: 'manual', transport: 'popup', catId: CAT_ID };
      const show = openMade(transfer);
      await answerDaysSpend();
      fireEvent.click(await box());
      await approvable();
      mocks.accountIndex = 1;
      show();
      expect(held()).toBe(otherOwnerText);
      backOnTheFirst();
      show();
      await answerLedger({ ok: true, sats: 0 });
      expect(await box()).toHaveProperty('checked', false);
      expect(approve().hasAttribute('disabled')).toBe(true);
    }, 30_000);

    it.each(changes)(
      'the tick for a day that cannot be checked counts for nothing after another %s, also back on the first one',
      async (_what, switchTo) => {
        const damaged = { ok: false, reason: 'record-damaged', opensAt: Date.UTC(2099, 0, 3) };
        const show = openMade(mint);
        await waitFor(() => expect(mocks.ledger).not.toBeNull());
        await answerLedger(damaged);
        fireEvent.click(await screen.findByLabelText(DAY_NOT_CHECKED_TICK));
        await approvable();
        switchTo();
        show();
        expect(held()).toBe(otherOwnerText);
        backOnTheFirst();
        show();
        await answerLedger(damaged);
        expect(await screen.findByLabelText(DAY_NOT_CHECKED_TICK)).toHaveProperty('checked', false);
        expect(approve().hasAttribute('disabled')).toBe(true);
      },
      30_000
    );

    it('a picked coin counts for nothing after another account, also back on the first one', async () => {
      mocks.coins = [CLEAN, INSCRIBED];
      const show = openMade(mint);
      await answerDaysSpend();
      await approvable();
      fireEvent.click(screen.getByRole('button', { name: /details/iu }));
      fireEvent.click(await screen.findByTestId('cat21-cost-change-coin'));
      const row = screen
        .getAllByTestId('cat21-funding-picker-row')
        .find(({ textContent }) => textContent?.includes('aaaa'));
      const pick = row?.querySelector('[data-testid="cat21-funding-picker-pick"]');
      if (!pick) throw new Error('the coin is not offered');
      fireEvent.click(pick);
      expect(await box()).toHaveProperty('checked', false);
      mocks.accountIndex = 1;
      show();
      backOnTheFirst();
      show();
      await answerLedger({ ok: true, sats: 0 });
      await approvable();
      expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
      fireEvent.click(approve());
      expect((await toSign()).spends).toEqual([ownCoin]);
    }, 30_000);

    it.each<[string, RouteMocks['stored']]>([
      ['account', { accountIndex: 1, networkId: 'mainnet' }],
      ['key', { fingerprint: 'aabbccdd', accountIndex: 0, networkId: 'mainnet' }],
      ['network', { accountIndex: 0, networkId: 'testnet4' }],
    ])(
      'another %s in the stored state alone: a click books and signs nothing',
      async (_what, stored) => {
        openMade(mint);
        await answerDaysSpend();
        await approvable();
        mocks.stored = stored;
        fireEvent.click(approve());
        const error = await screen.findByTestId('cat21-confirmation-error', undefined, SETTLED);
        expect(error.textContent).toBe(otherOwnerText);
        expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
        expect(mocks.sign).not.toHaveBeenCalled();
      },
      30_000
    );

    /** Any witness will do: the network that would check it is not there. */
    function signAnyhow(psbt: Uint8Array) {
      const tx = btc.Transaction.fromPSBT(psbt);
      for (let at = 0; at < tx.inputsLength; at++) {
        tx.updateInput(at, { finalScriptWitness: [new Uint8Array(71), new Uint8Array(33)] }, true);
      }
      return Promise.resolve(tx);
    }

    it('a try that may be out keeps its own sentence on another account', async () => {
      mocks.sign.mockImplementation(signAnyhow);
      mocks.send.mockRejectedValue(new BroadcastOutcomeUnknownError('no answer'));
      const show = openMade(mint);
      await answerDaysSpend();
      await approvable();
      fireEvent.click(approve());
      await toSign();
      await answerLedger({ ok: true, sats: 0 });
      const error = await screen.findByTestId('cat21-confirmation-error', undefined, SETTLED);
      expect(error.textContent).toBe(outcomeUnknownText.line);
      expect(mocks.send).toHaveBeenCalledTimes(1);
      mocks.accountIndex = 1;
      show();
      expect(screen.getByTestId('cat21-confirmation-error').textContent).toBe(
        outcomeUnknownText.line
      );
      expect(held()).toBeUndefined();
      expect(approve().hasAttribute('disabled')).toBe(true);
    }, 30_000);

    it('a try that failed after the click keeps its own sentence on another account', async () => {
      mocks.sign.mockRejectedValue(new Error('no signature'));
      const show = openMade(mint);
      await answerDaysSpend();
      await approvable();
      fireEvent.click(approve());
      await waitFor(
        () => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }),
        SETTLED
      );
      await answerLedger({ ok: true, sats: 0 });
      const error = await screen.findByTestId('cat21-confirmation-error', undefined, SETTLED);
      const told = error.textContent;
      expect(told).not.toBe(otherOwnerText);
      mocks.accountIndex = 1;
      show();
      expect(screen.getByTestId('cat21-confirmation-error').textContent).toBe(told);
      expect(held()).toBeUndefined();
      expect(approve().hasAttribute('disabled')).toBe(true);
    }, 30_000);

    describe('after a click', () => {
      function told() {
        return screen.queryByTestId('cat21-confirmation-error')?.textContent;
      }
      function expectStillTold() {
        expect(told()).toBe(outcomeUnknownText.line);
        expect(approve().hasAttribute('disabled')).toBe(true);
        expect(mocks.send).toHaveBeenCalledTimes(1);
      }
      async function openCoins() {
        const details = screen.getByRole('button', { name: /details/iu });
        if (!screen.queryByTestId('cat21-cost-change-coin')) fireEvent.click(details);
        fireEvent.click(await screen.findByTestId('cat21-cost-change-coin'));
      }
      async function pick(txid: string) {
        await openCoins();
        const row = screen
          .getAllByTestId('cat21-funding-picker-row')
          .find(({ textContent }) => textContent?.includes(txid.slice(0, 4)));
        if (!row) throw new Error('the coin is not listed');
        fireEvent.click(within(row).getByTestId('cat21-funding-picker-pick'));
      }
      /** A mint whose send gets no answer; the function it returns shows the window again. */
      async function sendWithoutAnswer(coins: RouteMocks['coins'], isTicked = false) {
        mocks.coins = coins;
        mocks.sign.mockImplementation(signAnyhow);
        mocks.send.mockRejectedValue(new BroadcastOutcomeUnknownError('no answer'));
        const show = openMade(mint);
        await answerDaysSpend();
        if (isTicked) fireEvent.click(await box());
        await approvable();
        fireEvent.click(approve());
        await toSign();
        await answerLedger({ ok: true, sats: 0 });
        await waitFor(expectStillTold, SETTLED);
        return show;
      }

      it('that may have sent it, another coin leaves the sentence and Approve off', async () => {
        await sendWithoutAnswer([CLEAN, SECOND_CLEAN]);
        await pick(SECOND_CLEAN.txid);
        await screen.findByTestId('cat21-cost-line', undefined, SETTLED);
        expectStillTold();
        await pick(CLEAN.txid);
        await screen.findByTestId('cat21-cost-line', undefined, SETTLED);
        expectStillTold();
      }, 30_000);

      it('that may have sent it, a coin that asks for a tick leaves both', async () => {
        await sendWithoutAnswer([CLEAN, INSCRIBED]);
        await pick(INSCRIBED.txid);
        expect(await box()).toHaveProperty('checked', false);
        expectStillTold();
        fireEvent.click(await box());
        expect(await box()).toHaveProperty('checked', true);
        expectStillTold();
      }, 30_000);

      it('that may have sent it, a tick taken back leaves both', async () => {
        await sendWithoutAnswer([INSCRIBED], true);
        fireEvent.click(await box());
        expect(await box()).toHaveProperty('checked', false);
        expectStillTold();
      }, 30_000);

      it('that may have sent it, "Check again" leaves both', async () => {
        await sendWithoutAnswer([INSCRIBED, UNREAD], true);
        await openCoins();
        fireEvent.click(screen.getByTestId('cat21-funding-picker-scan'));
        expectStillTold();
        await waitFor(async () => expect(await box()).toHaveProperty('checked', false), SETTLED);
        expectStillTold();
      }, 30_000);

      it('that may have sent it, coins that go and come leave both', async () => {
        const show = await sendWithoutAnswer([CLEAN]);
        mocks.coins = [];
        show();
        await screen.findByTestId('cat21-funding-notice-insufficient', undefined, SETTLED);
        expectStillTold();
        mocks.coins = [CLEAN];
        show();
        await waitFor(
          () => expect(screen.queryByTestId('cat21-funding-notice-insufficient')).toBeNull(),
          SETTLED
        );
        expectStillTold();
      }, 30_000);

      async function failToSign(coins: RouteMocks['coins'], isTicked = false) {
        mocks.coins = coins;
        mocks.sign.mockRejectedValue(new Error('no signature'));
        openMade(mint);
        await answerDaysSpend();
        if (isTicked) fireEvent.click(await box());
        await approvable();
        fireEvent.click(approve());
        await toSign();
        await answerLedger({ ok: true, sats: 0 });
        await waitFor(() => expect(told()).toEqual(expect.any(String)), SETTLED);
        expect(told()).not.toBe(outcomeUnknownText.line);
      }

      it('that sent nothing, its error is not shown beside an open tick', async () => {
        await failToSign([INSCRIBED], true);
        fireEvent.click(await box());
        expect(await box()).toHaveProperty('checked', false);
        expect(told()).toBeUndefined();
        expect(approve().hasAttribute('disabled')).toBe(true);
      }, 30_000);

      it('that sent nothing, another coin ends its error and Approve is back', async () => {
        await failToSign([CLEAN, SECOND_CLEAN]);
        await pick(SECOND_CLEAN.txid);
        await approvable();
        expect(told()).toBeUndefined();
        expect(mocks.send).not.toHaveBeenCalled();
      }, 30_000);
    });

    it.each(changes)('a request window says to close it on another %s', async (_what, change) => {
      mocks.request = { mode: 'manual', transport: 'mcp-nmh' };
      const show = openRequest();
      await answerDaysSpend();
      await approvable();
      change();
      show();
      expect(held()).toBe(otherOwnerInRequestText);
      expect(approve().hasAttribute('disabled')).toBe(true);
      expectCancelWorks();
    });

    it.each(changes)(
      'an agent’s request without a click is answered once on another %s',
      async (_what, change) => {
        mocks.request = { mode: 'autonomous', transport: 'mcp-nmh' };
        const show = openRequest();
        await everythingButTheLedgerIn();
        expect(answers()).toEqual([]);
        change();
        show();
        await waitFor(() => expect(answers()).toHaveLength(1));
        expect(answers()[0]).toMatchObject({
          requestId: REQUEST_ID,
          result: {
            ok: false,
            value: {
              reason: 'intent-invariant-violated',
              detail: expect.stringContaining(otherOwnerInRequestText),
            },
          },
        });
        backOnTheFirst();
        show();
        await answerLedger({ ok: true, sats: 0 });
        await everythingButTheLedgerIn();
        expect(answers()).toHaveLength(1);
        expect(mocks.sign).not.toHaveBeenCalled();
      }
    );
  });
});

describe('a bid by hand, which the seller finishes and sends', () => {
  const CAT_ID = parseCatId('cc'.repeat(32));
  const coin = { txid: 'aa'.repeat(32), index: 1 };
  function signedBid() {
    const key = new Uint8Array(32).fill(3);
    const { script } = btc.p2wpkh(pubECDSA(key));
    const tx = new btc.Transaction({ lockTime: 21 });
    tx.addInput({ txid: 'bb'.repeat(32), index: 0, witnessUtxo: { script, amount: 546n } });
    tx.addInput({ ...coin, witnessUtxo: { script, amount: 60_000n } });
    tx.addOutput({ script, amount: 546n });
    tx.signIdx(key, 1);
    // As the SDK hands it over (`finalizeBidBuyerInputs`).
    tx.finalizeIdx(1);
    return tx;
  }
  /** The deps of one dialog, which shows a bid of `shown.bidSats`. */
  async function dialog() {
    const shown = { bidSats: 30_000 };
    const fee = { current: { kind: 'person', sats: null } } as const;
    const { result, rerender } = renderHook(
      () =>
        useCat21RpcDeps(
          CAT_ID,
          {
            get current(): DeclaredCat21Intent {
              return {
                kind: 'place_bid',
                intent: {
                  catId: CAT_ID,
                  catNumber: 7,
                  expectedCatIds: [CAT_ID],
                  expectedInscriptionIds: [],
                  bidSats: shown.bidSats,
                  sellerPaymentAddress: RECIPIENT,
                  feeRate: 2,
                  mode: 'manual',
                },
              };
            },
          },
          fee,
          { current: { requestId: 'bid', isTicked: false } }
        ),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
        ),
      }
    );
    await waitFor(() => expect(result.current.resolveCatUtxo(CAT_ID)).toBeDefined(), {
      timeout: 4_000,
    });
    return {
      shown,
      rerender,
      get deps() {
        return result.current;
      },
    };
  }
  async function postBid(tx: btc.Transaction, open?: Awaited<ReturnType<typeof dialog>>) {
    const { deps } = open ?? (await dialog());
    return deps.postBid({
      network: 'mainnet',
      catTxid: 'bb'.repeat(32),
      catVout: 0,
      cats: [],
      headlineCatNumber: 7,
      bidSats: 30_000,
      buyerOrdinalsAddress: ORDINALS,
      buyerPaymentAddress: PAYMENT,
      sellerPaymentAddress: RECIPIENT,
      psbtBase64: base64.encode(tx.toPSBT()),
    });
  }
  beforeEach(() => {
    mocks.note.mockReset().mockResolvedValue(undefined);
    mocks.signSession.mockReset().mockResolvedValue('signature');
    mocks.fetchCat21 = key =>
      Promise.resolve({
        id: key,
        number: 7,
        satpoint: `${'bb'.repeat(32)}:0:0`,
        address: ORDINALS,
        value: 546,
      });
    window.localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('[]')))
    );
    vi.mocked(postBidToCat21Orderbook)
      .mockReset()
      .mockResolvedValue({ ok: false, error: { code: 'network-error' } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is noted with the coins the wallet signed for before it leaves', async () => {
    const tx = signedBid();
    mocks.note.mockImplementation(() => {
      expect(mocks.signSession).toHaveBeenCalledTimes(1);
      expect(postBidToCat21Orderbook).not.toHaveBeenCalled();
      return Promise.resolve();
    });
    await expect(postBid(tx)).rejects.toThrow('network-error');
    expect(postBidToCat21Orderbook).toHaveBeenCalledTimes(1);
    expect(mocks.note.mock.calls).toEqual([
      [
        { rawTx: hex.encode(tx.unsignedTx), outpoints: [`${coin.txid}:${coin.index}`] },
        { mayShareUnclear: false },
      ],
    ]);
  });

  it('does not leave when it cannot be noted', async () => {
    mocks.note.mockRejectedValue(new Error('not noted'));
    await expect(postBid(signedBid())).rejects.toThrow('not noted');
    expect(postBidToCat21Orderbook).not.toHaveBeenCalled();
  });

  it('is not noted when the sign-in fails', async () => {
    mocks.signSession.mockRejectedValue(new Error('locked'));
    await expect(postBid(signedBid())).rejects.toThrow('locked');
    expect(mocks.note).not.toHaveBeenCalled();
  });

  it('is kept with its coins for the next click once its post failed, and gone once it is posted', async () => {
    const paying = { txid: coin.txid, vout: coin.index, value: 60_000, address: PAYMENT };
    mocks.coins = [paying, { txid: 'cc'.repeat(32), vout: 0, value: 90_000, address: PAYMENT }];
    const open = await dialog();
    const tx = signedBid();
    expect(await open.deps.spendableUtxos(PAYMENT)).toHaveLength(2);
    expect(open.deps.keptBid()).toBeNull();
    await expect(postBid(tx, open)).rejects.toThrow('network-error');
    // The coin is in use now, so a fresh read leaves it out.
    mocks.coins = mocks.coins.slice(1);
    expect(open.deps.keptBid()?.psbtBase64).toBe(base64.encode(tx.toPSBT()));
    expect(await open.deps.spendableUtxos(PAYMENT)).toEqual([
      expect.objectContaining({ txid: coin.txid, vout: coin.index }),
    ]);

    open.shown.bidSats = 31_000;
    expect(open.deps.keptBid()).toBeNull();
    expect(await open.deps.spendableUtxos(PAYMENT)).toEqual([
      expect.objectContaining({ txid: 'cc'.repeat(32) }),
    ]);
    open.shown.bidSats = 30_000;

    vi.mocked(postBidToCat21Orderbook).mockResolvedValue({ ok: true });
    await postBid(tx, open);
    expect(open.deps.keptBid()).toBeNull();
  });

  it.each<[string, () => void]>([
    ['the sign-in', () => void mocks.signSession.mockRejectedValue(new Error('locked'))],
    [
      'the clock',
      () =>
        vi.stubGlobal('fetch', () =>
          Promise.resolve(new Response('[]', { headers: { Date: new Date(0).toUTCString() } }))
        ),
    ],
    [
      'an unreadable note',
      () => void mocks.note.mockRejectedValue(new SendRefusedError('spent-coins-unreadable')),
    ],
  ])('is kept for the next click also when %s ended the first one', async (_label, prepare) => {
    prepare();
    const open = await dialog();
    const tx = signedBid();
    await expect(postBid(tx, open)).rejects.toThrow();
    expect(postBidToCat21Orderbook).not.toHaveBeenCalled();
    expect(open.deps.keptBid()?.psbtBase64).toBe(base64.encode(tx.toPSBT()));
  });

  it('is not kept once its coin is in use by another transaction', async () => {
    mocks.note.mockRejectedValue(new SendRefusedError('coin-already-spent'));
    const open = await dialog();
    await expect(postBid(signedBid(), open)).rejects.toThrow('This coin is used by');
    expect(open.deps.keptBid()).toBeNull();
  });

  it('is booked already while it is kept: the daily limit does not count it again', async () => {
    policy({ dailyCapSats: 40_000 });
    const open = await dialog();
    function limits() {
      return open.deps.evaluateAgentPolicy({
        catId: CAT_ID,
        catNumber: 7,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        bidSats: open.shown.bidSats,
        sellerPaymentAddress: RECIPIENT,
        feeRate: 2,
        mode: 'manual',
      });
    }
    await answerLedger({ ok: true, sats: 30_546 });
    await waitFor(() => expect(limits()).toMatchObject({ allowed: false }), { timeout: 4_000 });
    await expect(postBid(signedBid(), open)).rejects.toThrow('network-error');
    expect(limits()).toMatchObject({ allowed: true });
    open.shown.bidSats = 30_001;
    expect(limits()).toMatchObject({ allowed: false });
  });

  it('is posted again as it is after a clear refusal, which an open try before it outlasts', async () => {
    const open = await dialog();
    const tx = signedBid();
    /** The next click, which posts the kept bid as it is. */
    async function click(code: 'cats-bundle-drift' | 'network-error') {
      vi.mocked(postBidToCat21Orderbook).mockResolvedValue({ ok: false, error: { code } });
      const kept = open.deps.keptBid();
      const failure = await (kept ? open.deps.postBid(kept) : postBid(tx, open)).catch(String);
      expect(open.deps.keptBid()?.psbtBase64).toBe(base64.encode(tx.toPSBT()));
      return failure;
    }
    expect(await click('cats-bundle-drift')).toContain('so it is not posted.');
    expect(await click('network-error')).toContain('may or may not be posted');
    expect(await click('cats-bundle-drift')).toContain('an earlier try may be posted.');
  });

  it('is not kept once a coin that pays for it is gone', async () => {
    vi.mocked(postBidToCat21Orderbook).mockResolvedValue({
      ok: false,
      error: { code: 'psbt-buyer-input-unspendable' },
    });
    const open = await dialog();
    await expect(postBid(signedBid(), open)).rejects.toThrow('bids with another coin.');
    expect(mocks.note).toHaveBeenCalledTimes(1);
    expect(open.deps.keptBid()).toBeNull();
  });

  it.each<[string, () => void]>([
    ['account', () => void (mocks.accountIndex = 1)],
    ['network', () => void (mocks.networkId = 'testnet4')],
  ])('is gone after a change of the %s, also back on the first one', async (_label, change) => {
    const open = await dialog();
    await expect(postBid(signedBid(), open)).rejects.toThrow('network-error');
    expect(open.deps.keptBid()).not.toBeNull();
    change();
    open.rerender();
    expect(open.deps.keptBid()).toBeNull();
    mocks.accountIndex = 0;
    mocks.networkId = 'mainnet';
    open.rerender();
    expect(open.deps.keptBid()).toBeNull();
  });

  it('is gone with its dialog: a new one signs and books the same bid again', async () => {
    await expect(postBid(signedBid())).rejects.toThrow('network-error');
    expect((await dialog()).deps.keptBid()).toBeNull();
  });
});

it('a lock closes the dialog, and its signed bids go with it', () => {
  const closed = vi.fn();
  function Dialog() {
    useEffect(() => closed, []);
    return <p>The dialog</p>;
  }
  function page() {
    return (
      <MemoryRouter initialEntries={[RouteUrls.Cat21BuyConfirm]}>
        <Routes>
          <Route
            path={RouteUrls.Cat21BuyConfirm}
            element={
              <AccountGate>
                <Dialog />
              </AccountGate>
            }
          />
          <Route path={RouteUrls.Unlock} element={<p>Your password</p>} />
        </Routes>
      </MemoryRouter>
    );
  }
  const { rerender } = render(page());
  expect(screen.getByText('The dialog')).toBeTruthy();
  mocks.isUnlocked = false;
  rerender(page());
  expect(closed).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Your password')).toBeTruthy();
});

describe('an action by hand that the limits refuse', () => {
  const OPENS_AT = Date.now() + 86_400_000;
  function dayBox() {
    return screen.queryByTestId('cat21-unchecked-day-checkbox');
  }
  const COIN = { txid: 'aa'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };

  beforeEach(() => {
    const output = {
      indexed: true,
      sat_ranges: [[1953000000001000, 1953000000101000]] satisfies [number, number][],
      address: PAYMENT,
    };
    vi.stubGlobal(
      'fetch',
      ordOutputFetch({
        [`${COIN.txid}:${COIN.vout}`]: {
          ord: { ...output, inscriptions: [], runes: {} },
          cat21Ord: { ...output, cats: [], runes: null },
        },
      })
    );
    mocks.coins = [COIN];
  });

  function renderByHand() {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter
          initialEntries={[
            {
              pathname: RouteUrls.Cat21MintConfirm,
              state: { intent: { recipient: RECIPIENT, feeRate: 2 }, madeFor: MADE_FOR },
            },
          ]}
        >
          <Routes>
            <Route path={RouteUrls.Cat21MintConfirm} element={<Cat21ConfirmDialogRoute />} />
            <Route path={RouteUrls.Cat21AgentPolicy} element={<p>The limits page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }
  async function approve() {
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    const button = await screen.findByTestId('cat21-confirmation-approve');
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false), { timeout: 4_000 });
    fireEvent.click(button);
  }

  const refusals: [string, Record<string, unknown>, string][] = [
    [
      'an unticked action',
      { allowedOperations: ['cat21_transfer'] },
      'This action is not allowed in your spending limits for this account. You can allow it there.',
    ],
    [
      'an entry that cannot be read',
      { dailyCapSats: 'lots' },
      'Your spending limits could not be read, so nothing was signed. Open the limit settings and save them again.',
    ],
  ];

  it.each(refusals)(
    '%s: says why, signs nothing and opens the limits',
    async (_name, over, sentence) => {
      policy(over);
      renderByHand();
      await approve();
      expect((await screen.findByTestId('cat21-confirmation-error')).textContent).toBe(sentence);
      expect(mocks.sign).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('cat21-confirmation-open-limits'));
      expect(await screen.findByText('The limits page')).toBeTruthy();
    }
  );

  it('a limit in sats is refused in its own words, without the link', async () => {
    policy({ maxSpendPerActionSats: 100 });
    renderByHand();
    await approve();
    expect((await screen.findByTestId('cat21-confirmation-error')).textContent).toBe(
      'This is over your per-action spending limit. Raise it in settings, then start again.'
    );
    expect(screen.queryByTestId('cat21-confirmation-open-limits')).toBeNull();
  });

  it.each(refusals)(
    '%s, without the funds: the box says why and opens the limits, before any click',
    async (_name, over, sentence) => {
      policy(over);
      mocks.coins = [];
      renderByHand();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
      const limit = await screen.findByTestId('cat21-funding-notice-limit', undefined, {
        timeout: 4_000,
      });
      expect(limit.textContent).toBe(sentence);
      expect(screen.queryByTestId('cat21-confirmation-error')).toBeNull();
      fireEvent.click(screen.getByTestId('cat21-confirmation-open-limits'));
      expect(await screen.findByText('The limits page')).toBeTruthy();
    }
  );

  const NOT_CHECKED =
    'The wallet could not check your spending limits, so nothing was signed this time. Try again in a moment.';
  const OVER_THE_DAY =
    'This is over your daily spending limit. Raise it in settings and start again, or try tomorrow. Nothing was signed this time.';
  const DAMAGED =
    "The wallet's record of what you spent today is damaged, so nothing was signed this time. Do not remove the extension: that would delete the wallet stored here.";
  const LOCKED_TO = Date.parse('2026-12-14T00:00:00Z');
  async function booking() {
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }));
  }

  it.each<[string, string, string, OpensAt?]>([
    ['storage does not answer', 'persist-failed', NOT_CHECKED],
    ['the ledger cannot be read', 'read-failed', NOT_CHECKED],
    ['the stored state cannot be read', 'storage-failed', NOT_CHECKED],
    ['the ledger is damaged', 'record-damaged', DAMAGED],
    ['an agent is locked out', 'agent-locked', agentWindowLockedSentence(null)],
    ['locked out to a day', 'agent-locked', agentWindowLockedSentence(LOCKED_TO), LOCKED_TO],
    [
      'locked out at least to a day',
      'agent-locked',
      agentWindowLockedSentence({ atLeast: LOCKED_TO }),
      { atLeast: LOCKED_TO },
    ],
    ['another account or network by then', 'account-changed', otherOwnerText],
    ['the day is spent meanwhile', 'spend-above-daily-cap', OVER_THE_DAY],
  ])('the booking is refused, %s: nothing is signed', async (_, reason, sentence, opensAt) => {
    policy({ dailyCapSats: 1_000_000 });
    renderByHand();
    await approve();
    await booking();
    expect(mocks.ledger?.request).toMatchObject({
      accountId: ACCOUNT_KEY,
      networkId: 'mainnet',
      requestId: null,
      isTicked: false,
    });
    await answerLedger({ ok: false, reason, opensAt });
    expect((await screen.findByTestId('cat21-confirmation-error')).textContent).toBe(sentence);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('an earlier click has signed: the sentence speaks of this one', async () => {
    policy({ dailyCapSats: 1_000_000 });
    mocks.sign.mockResolvedValue({ hex: '00', weight: 400, inputsLength: 0 });
    // The node refuses it, so it is known not to be sent and Approve stays free.
    mocks.send.mockRejectedValue(
      new Error('sendrawtransaction RPC error: {"code":-26,"message":"tx-size"}')
    );
    renderByHand();
    await approve();
    await booking();
    await answerLedger({ ok: true, sats: 852 });
    await screen.findByTestId('cat21-confirmation-error');
    expect(mocks.sign).toHaveBeenCalledTimes(1);

    const first = mocks.ledger;
    const again = screen.getByTestId('cat21-confirmation-approve');
    await waitFor(() => expect(again.hasAttribute('disabled')).toBe(false), { timeout: 4_000 });
    fireEvent.click(again);
    await waitFor(() => expect(mocks.ledger).not.toBe(first));
    await booking();
    await answerLedger({ ok: false, reason: 'persist-failed' });
    await waitFor(() =>
      expect(screen.getByTestId('cat21-confirmation-error').textContent).toBe(NOT_CHECKED)
    );
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });

  const answersAtTheEnd: [string, () => void, string][] = [
    [
      'the fee ceiling is lowered',
      () => policy({ dailyCapSats: 1_000_000, maxFeeRateSatPerVbyte: 1 }),
      'This fee is above your limit. Lower the fee, or raise the limit in settings, then start again. Nothing was signed this time.',
    ],
    [
      'the limits are not answered',
      () => {
        mocks.limits = () => Promise.resolve(null);
      },
      'Your spending limits could not be read, so nothing was signed. Open the limit settings and save them again.',
    ],
  ];
  it.each(answersAtTheEnd)(
    'the last question before the signature, %s: not booked, not signed',
    async (_, change, sentence) => {
      policy({ dailyCapSats: 1_000_000 });
      renderByHand();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
      const button = await screen.findByTestId('cat21-confirmation-approve');
      await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false), { timeout: 4_000 });
      // The page has not heard of it.
      change();
      fireEvent.click(button);
      expect((await screen.findByTestId('cat21-confirmation-error')).textContent).toBe(sentence);
      expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
      expect(mocks.sign).not.toHaveBeenCalled();
    }
  );

  it('a damaged ledger is said before the click, and the tick counts for one signature', async () => {
    policy({ dailyCapSats: 1_000_000 });
    renderByHand();
    await ledgerAsked();
    await answerLedger({ ok: false, reason: 'record-damaged', opensAt: OPENS_AT });
    const notice = await screen.findByTestId('cat21-unchecked-day-notice');
    expect(notice.textContent).toBe(`${DAY_NOT_CHECKED_NOTICE}${DAY_NOT_CHECKED_TICK}`);
    const button = screen.getByTestId('cat21-confirmation-approve');
    // The coins are read and the cost is known; only the tick is missing.
    await screen.findByTestId('cat21-cost-details-toggle', undefined, { timeout: 4_000 });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(dayBox()).toHaveProperty('checked', false);
    fireEvent.click(screen.getByLabelText(DAY_NOT_CHECKED_TICK));
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    fireEvent.click(button);
    await booking();
    expect(mocks.ledger?.request).toMatchObject({ requestId: null, isTicked: true });
    await answerLedger({ ok: false, reason: 'persist-failed' });
    expect((await screen.findByTestId('cat21-confirmation-error')).textContent).toBe(NOT_CHECKED);
    expect(dayBox()).toHaveProperty('checked', false);
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('a damaged ledger found by the booking: nothing signed, then the notice and the tick', async () => {
    policy({ dailyCapSats: 1_000_000 });
    renderByHand();
    await approve();
    await booking();
    const click = mocks.ledger;
    await answerLedger({ ok: false, reason: 'record-damaged', opensAt: OPENS_AT });
    expect((await screen.findByTestId('cat21-confirmation-error')).textContent).toBe(DAMAGED);
    await waitFor(() => expect(mocks.ledger).not.toBe(click));
    expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
    await answerLedger({ ok: false, reason: 'record-damaged', opensAt: OPENS_AT });
    expect(await screen.findByTestId('cat21-unchecked-day-notice')).toBeTruthy();
    const button = screen.getByTestId('cat21-confirmation-approve');
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByLabelText(DAY_NOT_CHECKED_TICK));
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false), { timeout: 4_000 });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('the limit per action still refuses while the ledger is damaged', async () => {
    policy({ maxSpendPerActionSats: 100 });
    renderByHand();
    await ledgerAsked();
    await answerLedger({ ok: false, reason: 'record-damaged', opensAt: OPENS_AT });
    fireEvent.click(await screen.findByLabelText(DAY_NOT_CHECKED_TICK));
    const button = screen.getByTestId('cat21-confirmation-approve');
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false), { timeout: 4_000 });
    fireEvent.click(button);
    expect((await screen.findByTestId('cat21-confirmation-error')).textContent).toBe(
      'This is over your per-action spending limit. Raise it in settings, then start again.'
    );
    expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
  });

  it('without limits a damaged ledger is not mentioned and holds nothing', async () => {
    mocks.policy = {};
    renderByHand();
    await ledgerAsked();
    await answerLedger({ ok: false, reason: 'record-damaged', opensAt: OPENS_AT });
    const button = await screen.findByTestId('cat21-confirmation-approve');
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false), { timeout: 4_000 });
    expect(dayBox()).toBeNull();
    fireEvent.click(button);
    await booking();
    expect(mocks.ledger?.request).toMatchObject({ isTicked: false });
  });

  it('what is signed is compared with the fee on the window', async () => {
    policy({ dailyCapSats: 1_000_000 });
    vi.mocked(assertSignedAsShown).mockClear();
    renderByHand();
    await approve();
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }));
    fireEvent.click(screen.getByTestId('cat21-cost-details-toggle'));
    const row = await screen.findByTestId('cat21-cost-part-fee');
    const [psbt] = vi.mocked(assertSignedAsShown).mock.lastCall ?? [];
    if (!psbt) throw new Error('nothing was compared');
    const tx = btc.Transaction.fromPSBT(psbt);
    let fee = BigInt(COIN.value);
    for (let index = 0; index < tx.outputsLength; index++) {
      fee -= tx.getOutput(index).amount ?? 0n;
    }
    // A mint of one input and two outputs, 153 vB, at the 2 sat/vB asked for.
    expect(fee).toBe(306n);
    expect(row.textContent).toContain('306');
    expect(vi.mocked(assertSignedAsShown).mock.lastCall?.[2]).toMatchObject({
      fee: { kind: 'person', sats: 306 },
    });
    await answerLedger({ ok: false, reason: 'spend-ledger-failed' });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('what an agent signs without a click is compared too, without a fee on the window', async () => {
    policy({ dailyCapSats: 1_000_000 });
    vi.mocked(assertSignedAsShown).mockClear();
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }));
    expect(mocks.ledger?.request).toMatchObject({ requestId: REQUEST_ID });
    expect(vi.mocked(assertSignedAsShown).mock.lastCall?.[2]).toMatchObject({
      fee: { kind: 'agent' },
    });
    await answerLedger({ ok: false, reason: 'spend-ledger-failed' });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('an entry without a list of actions leaves the action to the person', async () => {
    policy({ allowedOperations: undefined });
    mocks.coins = [];
    renderByHand();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    // Only the coins are missing: no limit is named.
    const reason = await screen.findByTestId('cat21-funding-notice-reason', undefined, {
      timeout: 4_000,
    });
    expect(reason.textContent).toMatch(/Add funds/u);
    expect(screen.queryByTestId('cat21-funding-notice-limit')).toBeNull();
    expect(screen.queryByTestId('cat21-confirmation-open-limits')).toBeNull();
  });
});

describe('an action an agent asks for and a person confirms', () => {
  describe.each(['a mint', 'a transfer', 'a bid', 'a bid to accept', 'an ask'])(
    '%s, in a window of its own',
    () => {
      it.todo('after success: it closes, and more clicks sign, book and send nothing');
      it.todo('after "Cancel": it closes, and nothing is signed, booked or sent');
      it.todo('after a refusal the agent heard: it says why until its button closes it');
      it.todo('cancelled while another window still checks: that one signs and books nothing');
    }
  );
  it.todo('locked while it signs: after the password it is approved once more, and one leaves');
  it.todo('a tab with the request, and no page behind it, is not closed');
});
