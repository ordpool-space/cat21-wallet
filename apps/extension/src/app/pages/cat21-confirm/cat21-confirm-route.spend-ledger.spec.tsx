// @vitest-environment jsdom
import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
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
import { cat21OrdBase, ordBase, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { lockManager } from '@tests/unit/request-window';
import { storedRoot } from '@tests/unit/stored-root';
import axios from 'axios';
import {
  BroadcastOutcomeUnknownError,
  NBSP,
  keepNumbersOnOneLine,
  parseCatId,
} from 'ordpool-sdk/core';
import { REHYDRATE } from 'redux-persist';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createMarketData,
  createMarketPair,
  defaultNetworksKeyedById,
  requireServerFor,
} from '@leather.io/models';
import type { Cat21OrdApiClient, UserSettings } from '@leather.io/services';
import { createMoney } from '@leather.io/utils';

import { CAT21_LIMITS_PORT } from '@shared/cat21-limits-messages';
import { CAT21_SPEND_PORT, type Cat21SpendRequest } from '@shared/cat21-spend-messages';
import {
  DAY_NOT_CHECKED_NOTICE,
  DAY_NOT_CHECKED_TICK,
  type OpensAt,
  agentLockedDetail,
  agentWindowLockedSentence,
} from '@shared/cat21/damaged-spend-record';
import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import { type HeldAs, spendOf } from '@shared/cat21/spent-outpoints';
import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';
import { RouteUrls } from '@shared/route-urls';
import { servicesEnvironment } from '@shared/services-environment';
import { OWN_SENDS_KEY } from '@shared/storage/own-sends-keys';
import { openStoredWallet, walletIdOf } from '@shared/storage/wallet-of-window';

import { assertSigningOwnWallet } from '@app/common/assert-signing-own-wallet';
import { postBidToCat21Orderbook } from '@app/common/cat21-orderbook/cat21-orderbook-client';
import { readAgainInterval } from '@app/common/hooks/use-read-again-while-held';
import { endMissedLock, missedLockReason, subscribeToMissedLock } from '@app/common/missed-lock';
import {
  lockedText,
  nothingSignedText,
  otherOwnerInRequestText,
  otherOwnerText,
} from '@app/common/nothing-signed';
import { queryClient } from '@app/common/persistence';
import { Cat21List } from '@app/pages/cat21-list/cat21-list';
import { AccountGate } from '@app/routes/account-gate';
import { ExtensionHttpCacheService } from '@app/services/extension-http-cache.service';
import { keepUnlockId } from '@app/store/unlock-id';
import { attachNativeHostToPopupRelay } from '@background/cat21/attach-native-host-to-popup-relay';
import { stashCat21Request } from '@background/cat21/popup-bridge';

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
  /** Hands a signed transaction to the service worker, which sends it. */
  send: ReturnType<typeof vi.fn>;
  /** Posts a bid to the orderbook. */
  postBid: ReturnType<typeof vi.fn>;
  /** Posts an ask to the orderbook. */
  postAsk: ReturnType<typeof vi.fn>;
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
  /** The wallet's own client of cat21-ord with its cache, in place of `fetchCat21`. */
  ord: Cat21OrdApiClient | null;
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
  stored: { fingerprint?: string; accountIndex: number; networkId: string; wallet?: string };
  /** Whether the wallet is unlocked in this window. */
  isUnlocked: boolean;
  /** The fresh read of the coins a click makes. */
  clickRead(): Promise<void>;
  /** The coins a transaction the network no longer knows was signed for. */
  freedCoins(): Promise<Set<string>>;
  /** A bitcoin in US dollars, and who hears of another price. */
  dollars: number | null;
  onPrice: (() => void)[];
  /** Asks which earlier transactions to a script may have been sent; Home shows the same. */
  triesTo: ReturnType<typeof vi.fn>;
  /** Earlier transactions to the script that turned out to be sent. */
  triesSent: string[];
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
    postBid: vi.fn(),
    postAsk: vi.fn(),
    note: vi.fn(),
    signSession: vi.fn(),
    sendMessage: vi.fn(() => Promise.resolve()),
    policy: {},
    limits: () => Promise.resolve(null),
    changed: new Set(),
    request: { mode: 'autonomous', transport: 'mcp-nmh' },
    fetchCat21: () => Promise.reject(new Error('no cat to read')),
    ord: null,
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
    triesTo: vi.fn(),
    triesSent: [],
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
  useCurrentNetwork: () => ({
    id: mocks.networkId,
    chain: {
      bitcoin: {
        bitcoinNetwork: 'mainnet',
        mode: 'mainnet',
        bitcoinUrl: 'https://api.ordpool.space/api',
      },
    },
  }),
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
  askOpenSends: async () => {
    const open: string[] = await mocks.triesTo('Home');
    return open.map(txid => ({ state: 'sending', txid, at: 1 }));
  },
  askTriesTo: async (_connect: unknown, _wallet: unknown, script: string) => ({
    open: await mocks.triesTo(script),
    ended: mocks.triesSent.map(txid => ({ txid, became: 'sent' })),
  }),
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
  postBidToCat21Orderbook: mocks.postBid,
  publishCat21Ask: mocks.postAsk,
}));
vi.mock('@app/common/cat21-orderbook/use-cat21-session-signer', () => ({
  useCat21SessionSigner: () => ({
    ordinalsAddress: ORDINALS,
    signBip322: mocks.signSession,
    assertMayPost: () => Promise.resolve(),
  }),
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
// The services' container is not built in this page; only a transfer and an ask read a cat.
vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getCat21OrdApiClient: () =>
    mocks.ord ?? {
      fetchCat21: (key: string) => mocks.fetchCat21(key),
      // The coin of the cat, read before an ask is posted.
      fetchOutput: () => Promise.resolve({ cats: [`${CAT_ID}i0`] }),
    },
}));
// The signing libraries do not load in jsdom; no case signs. The limiter of the requests to
// cat21-ord asks for the network.
vi.mock('@leather.io/bitcoin', () => ({ bitcoinNetworkModeToCoreNetworkMode: () => 'mainnet' }));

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
  mocks.postBid.mockReset();
  mocks.postAsk.mockReset();
  mocks.freedCoins = () => Promise.resolve(new Set());
  mocks.triesTo.mockReset().mockResolvedValue([]);
  mocks.triesSent = [];
  mocks.sendMessage.mockClear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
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
  // The unlock the session names above.
  keepUnlockId(`${walletIdOf(storedRoot())}:this unlock`);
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

const CAT_ID = 'cc'.repeat(32);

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

/** A buyer's bid for the cat on a coin of `coinSats`, as the seller's window gets it. */
function bidToAccept(over: Record<string, unknown> = {}, coinSats = 546, runestone = '') {
  function scriptOf(address: string) {
    return btc.OutScript.encode(btc.Address(btc.NETWORK).decode(address));
  }
  const bid = new btc.Transaction({ lockTime: 21, allowUnknownOutputs: true });
  bid.addInput({
    txid: CAT_ID,
    index: 0,
    witnessUtxo: { script: scriptOf(ORDINALS), amount: BigInt(coinSats) },
  });
  bid.addInput({
    txid: 'ab'.repeat(32),
    index: 1,
    witnessUtxo: { script: scriptOf(RECIPIENT), amount: 200_000n },
  });
  bid.addOutputAddress(RECIPIENT, 546n, btc.NETWORK);
  // The price and what the seller's coin held.
  bid.addOutputAddress(PAYMENT, BigInt(100_000 + coinSats), btc.NETWORK);
  if (runestone) bid.addOutput({ script: hex.decode(runestone), amount: 0n });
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

/**
 * "Check again" on a coin's card and a click refused for its confirmation read
 * the coins once more. What was ticked before counts for nothing, also when the
 * same request comes back. An accepted bid has a box too, but spends no funding
 * coin and so has no "Check again".
 */
describe('a tick before the coins are read again', () => {
  const INSCRIPTION = `${'dd'.repeat(32)}i0`;
  const SECOND = `${'ee'.repeat(32)}i0`;
  const INSCRIBED = { txid: 'aa'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  const CLEAN = { txid: 'ab'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  const SECOND_CLEAN = { ...CLEAN, txid: '99'.repeat(32) };
  const UNREAD = { txid: 'bb'.repeat(32), vout: 1, value: 50_000, address: PAYMENT };
  const SETTLED = { timeout: 8_000 };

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
  /** The sats of the inscribed coin when `count` of them are the first of a block, from its second on. */
  function withFirstsOfBlocks(count: number) {
    const firsts = Array.from({ length: count }, (_, i) => {
      const sat = (i + 2) * 5_000_000_000;
      return [sat, sat + 1];
    });
    const common = 1953000000001000;
    return [[common, common + 1], ...firsts, [common + 1, common + INSCRIBED.value - count]];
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
      const records = new Map<string, object>([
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
        // The cat's coin is unspent (`GET /tx/<txid>/outspend/<vout>` of the bitcoin API).
        [`/api/tx/${CAT_ID}/outspend/0`, { spent: false }],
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

  it('a mint whose coin turns out to have no box at the click: says so, and reads the coins again', async () => {
    mocks.request = { mode: 'manual', transport: 'popup' };
    mocks.coins = [INSCRIBED];
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    fireEvent.click(await box());
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));

    // From the read after the click's own scan on, ord names more rare sats than a scan
    // lists, and not where the inscription lies.
    const { ord } = answersFor(INSCRIBED.value, PAYMENT, [INSCRIPTION], []);
    const manyRareSats = { ...ord, spent: false, sat_ranges: withFirstsOfBlocks(1_100) };
    const before = globalThis.fetch;
    let reads = 0;
    vi.stubGlobal('fetch', (input: string) => {
      const url = decodeURIComponent(input);
      if (url === `${ordBase}/output/${INSCRIBED.txid}:0`) {
        reads += 1;
        if (reads > 1) return Promise.resolve(Response.json(manyRareSats));
      }
      if (reads > 1 && url.endsWith(`/inscription/${INSCRIPTION}`))
        return Promise.resolve(new Response('', { status: 503 }));
      return before(input);
    });
    fireEvent.click(approve());

    await waitFor(() => expect(reads).toBeGreaterThan(2), SETTLED);
    await waitFor(
      () => expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull(),
      SETTLED
    );
    await screen.findAllByText(
      'This coin could not be read, so it cannot be moved safely. Try again.',
      undefined,
      SETTLED
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(mocks.sign).not.toHaveBeenCalled();
  }, 30_000);

  it('a click refused with the sentence the notice then shows: it is said once', async () => {
    mocks.request = { mode: 'manual', transport: 'popup' };
    mocks.coins = [INSCRIBED];
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    fireEvent.click(await box());
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));

    // The scan of the coin stays as it was; the read after it names more rare sats than a
    // scan lists, and not where the inscription lies.
    const { ord } = answersFor(INSCRIBED.value, PAYMENT, [INSCRIPTION], []);
    const manyRareSats = { ...ord, spent: false, sat_ranges: withFirstsOfBlocks(1_100) };
    const before = globalThis.fetch;
    let reads = 0;
    // The click scans and reads the coin; the window then scans it once more, and reads it.
    function isRead() {
      return reads === 2 || reads > 3;
    }
    vi.stubGlobal('fetch', (input: string) => {
      const url = decodeURIComponent(input);
      if (url === `${ordBase}/output/${INSCRIBED.txid}:0`) {
        reads += 1;
        if (isRead()) return Promise.resolve(Response.json(manyRareSats));
      }
      if (isRead() && url.endsWith(`/inscription/${INSCRIPTION}`))
        return Promise.resolve(new Response('', { status: 503 }));
      return before(input);
    });
    fireEvent.click(approve());

    await waitFor(() => expect(reads).toBeGreaterThan(3), SETTLED);
    const reason = await screen.findByTestId('cat21-funding-notice-reason', undefined, SETTLED);
    expect(reason.textContent).toBe(
      'This coin could not be read, so it cannot be moved safely. Try again.'
    );
    expect(screen.getAllByText(/This coin could not be read/u)).toEqual([reason]);
    expect(mocks.sign).not.toHaveBeenCalled();
  }, 30_000);

  it('a coin that cannot pay, once the agent has its answer: nobody is asked for another one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const arrivedAt = Date.now();
      const { storage, ...browser } = chrome;
      vi.stubGlobal('chrome', {
        ...browser,
        storage: {
          ...storage,
          session: {
            ...storage.session,
            get: async (keys: string[]) => {
              const entries = Object.entries(await storage.session.get(keys));
              return Object.fromEntries(
                entries.map(([key, value]) => [
                  key,
                  key.startsWith('cat21-request-') ? { ...value, stashedAt: arrivedAt } : value,
                ])
              );
            },
          },
        },
      });
      mocks.request = { mode: 'manual', transport: 'mcp-nmh' };
      mocks.coins = [CLEAN, INSCRIBED];
      const { ord, cat21Ord } = answersFor(INSCRIBED.value, PAYMENT, [], []);
      const satRanges = { spent: false, sat_ranges: withFirstsOfBlocks(1_001) };
      const manyRareSats = new Map<string, object>([
        [`${ordBase}/output/${INSCRIBED.txid}:0`, { ...ord, ...satRanges }],
        [`${cat21OrdBase}/output/${INSCRIBED.txid}:0`, { ...cat21Ord, ...satRanges }],
        [
          `${requireServerFor('bitcoin-api', 'mainnet')}/tx/${INSCRIBED.txid}/outspend/0`,
          { spent: false },
        ],
      ]);
      const before = globalThis.fetch;
      vi.stubGlobal('fetch', (input: string) => {
        const answer = manyRareSats.get(decodeURIComponent(input));
        return answer ? Promise.resolve(Response.json(answer)) : before(input);
      });
      renderRoute();
      await ledgerAsked();
      await answerLedger({ ok: true, sats: 0 });
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
      fireEvent.click(screen.getByRole('button', { name: /details/iu }));
      fireEvent.click(await screen.findByTestId('cat21-cost-change-coin'));
      const rows = await screen.findAllByTestId('cat21-funding-picker-row', undefined, SETTLED);
      const row = rows.find(({ dataset }) => dataset.outpoint === `${INSCRIBED.txid}:0`);
      if (!row) throw new Error(`not in the list: ${rows.map(r => r.outerHTML).join()}`);
      fireEvent.click(within(row).getByTestId('cat21-funding-picker-pick'));
      const said =
        'The coin paying for this mint carries more than 1 000 rare sats, some of which can leave your wallet with this transaction.';
      const reason = await screen.findByTestId('cat21-funding-notice-reason', undefined, SETTLED);
      expect(reason.textContent?.replaceAll(NBSP, ' ')).toBe(`${said} Pick another coin.`);

      await act(() => vi.advanceTimersByTimeAsync(arrivedAt + 50_100 - Date.now()));
      await screen.findByTestId('cat21-confirmation-agent-answered', undefined, SETTLED);
      const after = screen.getByTestId('cat21-funding-notice-reason').textContent;
      expect(after?.replaceAll(NBSP, ' ')).toBe(said);
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(mocks.sign).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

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

  const EARLIER_MINT =
    'An earlier transaction to this address may have been sent. Check your activity before you mint again.I know that this may be a second mint';
  it('a mint after one that may have been sent waits for a tick, which is for one click', async () => {
    mocks.request = { mode: 'manual', transport: 'mcp-nmh' };
    mocks.coins = [CLEAN];
    mocks.triesTo.mockResolvedValue(['ef'.repeat(32)]);
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await screen.findByTestId('cat21-cost-line', undefined, SETTLED);
    const notice = await screen.findByTestId('earlier-try');
    expect(notice.textContent).toBe(EARLIER_MINT);
    const script = btc.OutScript.encode(btc.Address(btc.NETWORK).decode(RECIPIENT));
    expect(mocks.triesTo.mock.calls).toEqual([['Home'], [hex.encode(script)]]);
    expect(approve().hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('earlier-try-checkbox'));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
    mocks.clickRead = () => Promise.reject(new Error('funding-read-failed'));
    fireEvent.click(approve());
    await screen.findByTestId('cat21-confirmation-error', undefined, SETTLED);
    expect(screen.getByTestId('earlier-try-checkbox')).toHaveProperty('checked', false);
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(mocks.sign).not.toHaveBeenCalled();
  }, 30_000);

  it('a mint takes the press a second after the notice of an earlier one has changed', async () => {
    hold.isReal = true;
    mocks.request = { mode: 'manual', transport: 'popup' };
    mocks.coins = [CLEAN];
    const earlier = 'ef'.repeat(32);
    mocks.triesTo.mockResolvedValue([earlier]);
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await screen.findByTestId('cat21-cost-line', undefined, SETTLED);
    fireEvent.click(await screen.findByTestId('earlier-try-checkbox'));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);

    mocks.triesTo.mockResolvedValue([]);
    mocks.triesSent = [earlier];
    act(() => mocks.changed.forEach(tell => tell({ [OWN_SENDS_KEY]: {} }, 'session')));
    await waitFor(() =>
      expect(screen.getByTestId('earlier-try').textContent).toBe('The transaction was sent.')
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
  }, 30_000);

  it('a transfer spends the cat once, so an earlier one is not asked for', async () => {
    onCatCoin = [];
    mocks.request = { mode: 'manual', transport: 'popup', catId: CAT_ID };
    mocks.coins = [CLEAN];
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await screen.findByTestId('cat21-cost-line', undefined, SETTLED);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
    expect(mocks.triesTo).not.toHaveBeenCalled();
  }, 30_000);

  it('a bid to accept sells the cat once, so an earlier one is not asked for', async () => {
    mocks.request = { mode: 'manual', transport: 'popup', bid: bidToAccept() };
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await screen.findByTestId('cat21-confirmation-approve', undefined, SETTLED);
    expect(mocks.triesTo).not.toHaveBeenCalled();
  }, 30_000);

  it('an agent that mints without a click is not asked anything', async () => {
    mocks.request = { mode: 'autonomous', transport: 'mcp-nmh' };
    renderRoute();
    await ledgerAsked();
    await everythingButTheLedgerIn();
    expect(mocks.triesTo).not.toHaveBeenCalled();
    expect(screen.queryByTestId('earlier-try')).toBeNull();
  });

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
        const answer = {
          source: 'cat21-result-bus',
          requestId: REQUEST_ID,
          result: { ok: false, value: { reason: 'policy-denied', detail } },
        };
        await waitFor(() => expect(answers()).toEqual([answer]));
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
  async function expectCancelWorks() {
    const cancel = screen.getByTestId('cat21-confirmation-reject');
    expect(cancel.hasAttribute('disabled')).toBe(false);
    fireEvent.click(cancel);
    await until(() => answers().length > 0);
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
      await expectCancelWorks();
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
      await expectCancelWorks();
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
      expect(approve().textContent).toMatch(/^List for 21\s000\ssats$/u);
      expect(hold.shown).toMatch(/totalSats\W+21000\b/u);
      expect(shown('cat21-confirmation-held')).toBe(false);
      await expectCancelWorks();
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
    await expectCancelWorks();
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
      await expectCancelWorks();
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

  describe('an agent asks and the window missed that the wallet was locked', () => {
    const CALL = 'call-1';
    const requests: [string, () => Record<string, unknown>][] = [
      ['cat21_mint', () => ({ recipient: RECIPIENT, feeRate: 5, mode: 'manual' })],
      [
        'cat21_transfer',
        () => ({ catId: CAT_ID, recipient: RECIPIENT, feeRate: 5, mode: 'manual' }),
      ],
      ['cat21_create_ask', () => askForTheCat().bid],
      ['cat21_accept_bid', () => bidToAccept()],
      ['cat21_place_bid', () => bidForTheCat().bid],
    ];

    /** What the browser session holds; it outlives the page. */
    let stored: Map<string, unknown>;
    /** What was booked on the day's limit. */
    let booked: unknown[];
    const signed = vi.fn();

    function unlockedAs(name: string) {
      return `${walletIdOf(storedRoot())}:${name}`;
    }

    /** The real relay of the service worker, up to the address of the window it opens. */
    async function agentAsks(type: string, payload: Record<string, unknown>) {
      const hears: ((message: unknown) => void)[] = [];
      mocks.sendMessage.mockImplementation((message: unknown) => {
        for (const hear of [...hears]) hear(message);
        return Promise.resolve();
      });
      const answered = vi.fn();
      const asks: ((message: unknown) => void)[] = [];
      const opened = Promise.withResolvers<string>();
      function notAsked(): Promise<never> {
        return Promise.reject(new Error('not asked here'));
      }
      attachNativeHostToPopupRelay({
        port: {
          postMessage: answered,
          onMessage: { addListener: listener => asks.push(listener) },
          onDisconnect: { addListener: () => undefined },
        },
        hello: { readNetwork: () => null, subscribe: () => () => undefined },
        storage: chrome.storage.session,
        triggerPopupOpen(route, urlParams) {
          opened.resolve(`${route}?${urlParams.toString()}`);
          return Promise.resolve();
        },
        onMessage: {
          addListener: listener => hears.push(listener),
          removeListener: listener => hears.splice(hears.indexOf(listener), 1),
        },
        readOnlyProbes: {
          listCatsAtActiveAccount: notAsked,
          readWalletStatus: notAsked,
          readFeeRates: notAsked,
          orderbookAsks: notAsked,
          orderbookBids: notAsked,
          readCat21OrdStatus: notAsked,
        },
        verifyResultBusSender: () => true,
        runAutonomous: notAsked,
        resolveAcceptBid: notAsked,
      });
      asks.forEach(listener => listener({ id: CALL, type, payload }));
      return { answered, address: await opened.promise };
    }

    /** The stored request says that the window confirms it by itself. */
    function withoutClick() {
      for (const [key, entry] of stored)
        if (key.startsWith('cat21-request-')) Object(Object(entry).intent).mode = 'autonomous';
    }

    /** The password page takes the place of the route, as `AccountGate` does it, at the same address. */
    function Page() {
      const reason = useSyncExternalStore(subscribeToMissedLock, missedLockReason);
      return reason === null ? <Cat21ConfirmDialogRoute /> : <p>{reason}</p>;
    }

    beforeEach(() => {
      policy({ dailyCapSats: 1_000_000 });
      onCatCoin = [];
      mocks.coins = [CLEAN];
      booked = [];
      signed.mockReset();
      // As the real signer: it asks right before the signature, also for the orderbook.
      async function signAsReal() {
        await assertSigningOwnWallet({
          ...MADE_FOR,
          isAccountNamedByRequest: false,
          isNetworkNamedBySite: false,
        });
        signed();
        throw new Error('a signature was made');
      }
      mocks.sign.mockImplementation(signAsReal);
      mocks.signSession.mockImplementation(signAsReal);
      stored = new Map<string, unknown>([
        ['encryptionKey', 'session-key'],
        ['walletUnlockId', unlockedAs('this unlock')],
      ]);
      vi.stubGlobal('chrome', {
        ...chrome,
        storage: {
          ...chrome.storage,
          session: {
            get: (keys: string | string[]) =>
              Promise.resolve(
                Object.fromEntries(
                  [keys].flat().flatMap(key => (stored.has(key) ? [[key, stored.get(key)]] : []))
                )
              ),
            set(items: Record<string, unknown>) {
              for (const [key, value] of Object.entries(items))
                stored.set(key, structuredClone(value));
              return Promise.resolve();
            },
            remove(keys: string | string[]) {
              for (const key of [keys].flat()) stored.delete(key);
              return Promise.resolve();
            },
          },
        },
        runtime: {
          ...chrome.runtime,
          connect({ name }: { name: string }) {
            const listeners: ((message: unknown) => void)[] = [];
            return {
              postMessage(message: unknown) {
                if (name === CAT21_LIMITS_PORT) {
                  void mocks.limits().then(answer => listeners.forEach(hear => hear(answer)));
                  return;
                }
                if (Object(message).kind === 'book-manual') booked.push(message);
                queueMicrotask(() => listeners.forEach(hear => hear({ ok: true, sats: 0 })));
              },
              disconnect: () => undefined,
              onMessage: {
                addListener: (listener: (message: unknown) => void) => listeners.push(listener),
              },
              onDisconnect: { addListener: () => undefined },
            };
          },
        },
      });
    });
    afterEach(() => {
      endMissedLock();
      mocks.signSession.mockReset();
    });

    describe.each(['with a click', 'without a click'])('%s', how => {
      it.each(requests)(
        '%s: it is refused once, and does not run again after the password',
        async (type, payload) => {
          const agent = await agentAsks(type, payload());
          if (how === 'without a click') withoutClick();
          // Locked, and unlocked again elsewhere; nothing told this window.
          stored.set('walletUnlockId', unlockedAs('the next unlock'));
          render(
            <QueryClientProvider
              client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
            >
              <MemoryRouter initialEntries={['/', agent.address]}>
                <Routes>
                  <Route path="/" element={<p>Left</p>} />
                  <Route path="*" element={<Page />} />
                </Routes>
              </MemoryRouter>
            </QueryClientProvider>
          );
          if (how === 'with a click') {
            await screen.findByTestId('cat21-confirmation-approve', undefined, SETTLED);
            await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false), SETTLED);
            expect(agent.answered).not.toHaveBeenCalled();
            fireEvent.click(approve());
          }
          await screen.findByText(lockedText, undefined, SETTLED);
          await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
          expect(agent.answered).toHaveBeenCalledWith({
            type: `${type}:result`,
            id: CALL,
            payload: {
              ok: false,
              value: expect.objectContaining({ detail: expect.stringContaining(lockedText) }),
            },
          });

          // The password: the page that was open comes back in the unlock of this moment.
          keepUnlockId(unlockedAs('the next unlock'));
          act(() => endMissedLock());
          await screen.findByTestId('cat21-confirm-expired', undefined, SETTLED);
          expect(screen.queryByTestId('cat21-confirmation-approve')).toBeNull();
          expect(answers()).toHaveLength(1);
          expect(agent.answered).toHaveBeenCalledTimes(1);
          expect(signed).not.toHaveBeenCalled();
          expect(booked).toEqual([]);
          expect(mocks.send).not.toHaveBeenCalled();
        },
        30_000
      );
    });
  });
});

describe('a rare sat on the cat’s coin, by hand', () => {
  const SETTLED = { timeout: 8_000 };
  const COIN_SATS = 10_000;
  /** Block 814800's first sat: an uncommon one. */
  const FIRST_OF_BLOCK = 1_953_000_000_000_000;
  const CLEAN = { txid: 'ab'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  const STAYS = keepNumbersOnOneLine(
    'The uncommon sat from block 814800 is not lost: it stays yours.'
  );

  /** The indexes answer for the cat's coin with the uncommon sat `offset` sats into it. */
  function rareSatAt(offset: number) {
    const start = FIRST_OF_BLOCK - offset;
    coinOf([[start, start + COIN_SATS]]);
  }
  /** They answer with the first sats of 1,100 blocks from `first`, more than a scan lists, behind 100 common ones. */
  function moreThanAScanLists(first = 2, runes: string[] = []) {
    coinOf(
      [
        [FIRST_OF_BLOCK + 1_000, FIRST_OF_BLOCK + 1_100],
        ...Array.from({ length: 1_100 }, (_, i): [number, number] => {
          const sat = (i + first) * 5_000_000_000;
          return [sat, sat + 9];
        }),
      ],
      runes
    );
  }
  /** The indexes answer for the cat's coin with these sats on it. */
  function coinOf(sat_ranges: [number, number][], runes: string[] = []) {
    const { ord, cat21Ord } = answersFor(COIN_SATS, ORDINALS, [], [`${CAT_ID}i0`], runes);
    const outputs = ordOutputFetch({
      [`${CLEAN.txid}:0`]: answersFor(CLEAN.value, PAYMENT, [], []),
      [`${CAT_ID}:0`]: { ord: { ...ord, sat_ranges }, cat21Ord: { ...cat21Ord, sat_ranges } },
    });
    vi.stubGlobal('fetch', (input: string) => {
      const { pathname } = new URL(input);
      if (pathname === `/inscription/${CAT_ID}i0`)
        return Promise.resolve(
          Response.json({ id: `${CAT_ID}i0`, number: 21, satpoint: `${CAT_ID}:0:0` })
        );
      if (pathname === `/api/tx/${CAT_ID}/outspend/0`)
        return Promise.resolve(Response.json({ spent: false }));
      return outputs(input);
    });
  }

  /** The window for the request, with the limits read. */
  async function open(request: Partial<RouteMocks['request']>) {
    mocks.request = { mode: 'manual', transport: 'popup', ...request };
    mocks.coins = [CLEAN];
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
  }
  function approve() {
    return screen.getByTestId('cat21-confirmation-approve');
  }
  function isHeld() {
    return approve().hasAttribute('disabled');
  }
  /** The click books on the day's limit, then signs. */
  async function signsOnClick() {
    fireEvent.click(approve());
    await waitFor(
      () => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }),
      SETTLED
    );
    expect(mocks.sign).not.toHaveBeenCalled();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(mocks.sign).toHaveBeenCalledTimes(1), SETTLED);
  }

  beforeEach(() => {
    policy({ dailyCapSats: 1_000_000, maxSpendPerActionSats: 1_000_000 });
    mocks.fetchCat21 = key =>
      Promise.resolve({
        id: key,
        number: 21,
        satpoint: `${CAT_ID}:0:0`,
        address: ORDINALS,
        value: COIN_SATS,
      });
  });

  const leaving: [string, () => Partial<RouteMocks['request']>, string][] = [
    ['a transfer', () => ({ catId: CAT_ID }), `the recipient (${RECIPIENT})`],
    ['an accepted bid', () => ({ bid: bidToAccept({}, COIN_SATS) }), `the buyer (${RECIPIENT})`],
  ];
  it.each(leaving)(
    '%s that takes it along: Approve waits for the tick, and nothing is signed before',
    async (_name, request, where) => {
      rareSatAt(300);
      await open(request());
      const box = await screen.findByTestId('cat21-asset-consent-checkbox', undefined, SETTLED);
      expect(box).toHaveProperty('checked', false);
      expect(screen.getByTestId('cat21-asset-consent-statement').textContent).toBe(
        keepNumbersOnOneLine(`I know that the uncommon sat from block 814800 goes to ${where}.`)
      );
      expect(screen.getByTestId('cat21-cat-unit-confirm').textContent).toContain(
        keepNumbersOnOneLine(
          'This coin also carries the uncommon sat from block 814800. Moving it would move it too.'
        )
      );
      expect(screen.queryByTestId('cat21-cat-unit-stays')).toBeNull();
      expect(isHeld()).toBe(true);

      // Taken back, the tick is all that is missing.
      fireEvent.click(box);
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      fireEvent.click(box);
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
      expect(mocks.sign).not.toHaveBeenCalled();

      fireEvent.click(box);
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      await signsOnClick();
    },
    30_000
  );

  const staying: [string, number, () => Partial<RouteMocks['request']>][] = [
    [
      'a transfer to the own address',
      300,
      () => ({
        path: RouteUrls.Cat21TransferConfirm,
        bid: { mode: 'manual', catId: CAT_ID, recipient: ORDINALS, feeRate: 2 },
      }),
    ],
    [
      'an accepted bid that brings it back with the price',
      5_000,
      () => ({ bid: bidToAccept({}, COIN_SATS) }),
    ],
  ];
  it.each(staying)(
    '%s: one line, no box, Approve is live',
    async (_name, offset, request) => {
      rareSatAt(offset);
      await open(request());
      const lines = await screen.findAllByTestId('cat21-cat-unit-stays-line', undefined, SETTLED);
      expect(lines.map(line => line.textContent)).toEqual([STAYS]);
      expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
      expect(document.body.textContent).not.toContain('Moving it');
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      await signsOnClick();
    },
    30_000
  );

  /** The box of a coin with more rare sats than a scan lists, once it is there. */
  async function boxOfMoreThanListed(where: string) {
    const box = await screen.findByTestId('cat21-asset-consent-checkbox', undefined, SETTLED);
    expect(box).toHaveProperty('checked', false);
    expect(screen.getByTestId('cat21-asset-consent-statement').textContent).toBe(
      keepNumbersOnOneLine(
        `I know that this coin carries more than 1 000 rare sats, and whatever of them leaves goes to ${where}.`
      )
    );
    return box;
  }

  it.each(leaving)(
    '%s of more rare sats than a scan lists: Approve waits for the tick that says so, and nothing is signed before',
    async (_name, request, where) => {
      moreThanAScanLists();
      await open(request());
      const box = await boxOfMoreThanListed(where);
      expect(document.body.textContent).not.toContain('could not be read');
      expect(screen.getByTestId('cat21-cat-unit-confirm').textContent).toContain(
        keepNumbersOnOneLine(
          'This coin also carries more than 1 000 rare sats. Moving it would move them too.'
        )
      );
      // The sats the scan lists can all be looked up.
      expect(screen.getByTestId('cat21-cat-unit-count-label').textContent).toBe(
        keepNumbersOnOneLine('More than 1 000 rare sats')
      );
      const listed = screen.getAllByTestId('cat21-cat-unit-count-row');
      expect(listed).toHaveLength(1_000);
      expect(listed[0].textContent).toBe(keepNumbersOnOneLine('Uncommon sat from block 2'));
      expect(screen.queryByTestId('cat21-cat-unit-stays')).toBeNull();
      // Every read is in, so only the tick is missing.
      await everythingButTheLedgerIn();
      expect(isHeld()).toBe(true);

      fireEvent.click(box);
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      fireEvent.click(box);
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
      expect(mocks.sign).not.toHaveBeenCalled();

      fireEvent.click(box);
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      await signsOnClick();
    },
    30_000
  );

  it.each(leaving)(
    '%s whose coin reads differently after the tick: the tick does not count, nothing booked or signed',
    async (_name, request, where) => {
      moreThanAScanLists();
      await open(request());
      fireEvent.click(await boxOfMoreThanListed(where));
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      moreThanAScanLists(3);
      fireEvent.click(approve());
      expect(
        await screen.findByText(
          /^What goes along with this transaction changed after you confirmed it\./u,
          undefined,
          SETTLED
        )
      ).toBeDefined();
      expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
      expect(mocks.sign).not.toHaveBeenCalled();
    },
    30_000
  );

  /** The request as the agent sends it, and what the window shows when it carries a tick. */
  const byAnAgent: [
    string,
    string,
    (over: Record<string, unknown>) => Record<string, unknown>,
    () => void,
  ][] = [
    [
      'a transfer',
      RouteUrls.Cat21TransferConfirm,
      over => ({ catId: CAT_ID, recipient: RECIPIENT, feeRate: 5, ...over }),
      // The box is there for the person, and still empty.
      () =>
        expect(screen.getByTestId('cat21-asset-consent-checkbox')).toHaveProperty('checked', false),
    ],
    [
      'an accepted bid',
      RouteUrls.Cat21AcceptBidConfirm,
      over => bidToAccept(over, COIN_SATS),
      // The request is refused as a whole.
      () =>
        expect(document.body.textContent).toContain(
          'This could not be completed. Refresh and try again.'
        ),
    ],
  ];
  it.each(byAnAgent)(
    '%s an agent asks for with the tick it was told of: the window takes none of it',
    async (_name, path, payload, expectNotTaken) => {
      moreThanAScanLists();
      // On its own the agent is refused, and told what has to be confirmed, with its token.
      await open({ path, transport: 'mcp-nmh', bid: payload({ mode: 'autonomous' }) });
      await waitFor(() => expect(answers()).toHaveLength(1), SETTLED);
      const [{ result: refused }] = answers();
      expect(refused).toMatchObject({ ok: false, value: { reason: 'cat-utxo-refused' } });
      const [{ token }] = refused.value.consentFacts.requests;
      expect(token).toMatch(/^[0-9a-f]{64}$/u);
      cleanup();
      mocks.ledger = null;
      mocks.connects = 0;

      // The person's window: the same request with that token.
      await open({ path, transport: 'mcp-nmh', bid: payload({ assetConsents: [{ token }] }) });
      await everythingButTheLedgerIn();
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expectNotTaken();
      expect(mocks.ledger).toMatchObject({ request: { kind: 'spent-today' } });
      expect(mocks.sign).not.toHaveBeenCalled();
    },
    30_000
  );

  it.each(leaving)(
    '%s of more rare sats than a scan lists and a rune: one box, a statement for each',
    async (_name, request, where) => {
      moreThanAScanLists(2, ['UNCOMMON•GOODS']);
      await open(request());
      const box = await screen.findByTestId('cat21-asset-consent-checkbox', undefined, SETTLED);
      expect(
        screen.getAllByTestId('cat21-asset-consent-statement').map(({ textContent }) => textContent)
      ).toEqual(
        [
          `I know that Rune UNCOMMON•GOODS 2500\u00a0¤ goes to ${where}.`,
          `I know that this coin carries more than 1 000 rare sats, and whatever of them leaves goes to ${where}.`,
        ].map(keepNumbersOnOneLine)
      );
      await everythingButTheLedgerIn();
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
      expect(mocks.sign).not.toHaveBeenCalled();
      fireEvent.click(box);
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      await signsOnClick();
    },
    30_000
  );

  // Without any index a transfer has no coin that pays either, so only the accept shows
  // its box for contents that could not be checked.
  const unread: [string, () => Partial<RouteMocks['request']>, string, string[]][] = [
    [
      'a transfer',
      () => ({ catId: CAT_ID }),
      'This coin could not be read (the index answered 503), so it cannot be moved safely. Try again.',
      [],
    ],
    [
      'an accepted bid',
      () => ({ bid: bidToAccept({}, COIN_SATS) }),
      'This coin could not be read, so we cannot say what is on it. Try again, or confirm below.',
      [
        `I know that the contents of this coin could not be checked, and whatever is on it goes to the buyer (${RECIPIENT}).`,
      ],
    ],
  ];
  it.each(unread)(
    '%s whose coin no index answers for: told as unread, never with a count, and Approve is held',
    async (_name, request, sentence, ticks) => {
      vi.stubGlobal('fetch', () => Promise.resolve(new Response('busy', { status: 503 })));
      await open(request());
      await waitFor(
        () => expect(document.body.textContent).toContain(keepNumbersOnOneLine(sentence)),
        SETTLED
      );
      await waitFor(
        () =>
          expect(
            screen
              .queryAllByTestId('cat21-asset-consent-statement')
              .map(({ textContent }) => textContent)
          ).toEqual(ticks),
        SETTLED
      );
      expect(document.body.textContent).not.toMatch(/rare\ssats/u);
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
      expect(mocks.sign).not.toHaveBeenCalled();
    },
    30_000
  );

  /** The full ord answers for the cat's coin as before, cat21-ord with `answer`. */
  function cat21OrdAnswers(answer: (asBefore: Response) => Promise<Response>) {
    const both = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string) => {
      const asBefore = await both(input);
      return input === `${cat21OrdBase}/output/${CAT_ID}:0` ? answer(asBefore) : asBefore;
    });
  }
  const halfRead: [string, () => void][] = [
    [
      'one index does not answer for',
      () => cat21OrdAnswers(() => Promise.resolve(new Response('busy', { status: 503 }))),
    ],
    [
      'one index has not indexed yet',
      () =>
        cat21OrdAnswers(async asBefore =>
          Response.json({ ...(await asBefore.json()), indexed: false })
        ),
    ],
  ];
  // An index that is behind may still name the cat; one without an answer does not.
  const whatIsUnread: [string, () => Partial<RouteMocks['request']>, string, string[]][] = [
    [
      ...leaving[0],
      [
        `I know that this coin carries more than 1 000 rare sats, that the rest of its contents could not be checked, so the cat may not be on it, and that all of it goes to the recipient (${RECIPIENT}).`,
        `I know that this coin carries more than 1 000 rare sats, that the rest of its contents could not be checked, and that all of it goes to the recipient (${RECIPIENT}).`,
      ],
    ],
    [
      ...leaving[1],
      halfRead.map(
        () =>
          `I know that this coin carries more than 1 000 rare sats, that the rest of its contents could not be checked, and that whatever of it leaves goes to the buyer (${RECIPIENT}).`
      ),
    ],
  ];
  const halfReadCases = whatIsUnread.flatMap(([name, request, where, ticks]) =>
    halfRead.map(([how, readHalf], i) => ({
      name,
      how,
      request,
      where,
      tick: ticks[i],
      readHalf,
    }))
  );
  /** One box and one statement, `tick`, not ticked, and Approve books and signs nothing. */
  async function expectOnlyTheUnreadBox(tick: string) {
    await waitFor(
      () =>
        expect(
          screen
            .queryAllByTestId('cat21-asset-consent-statement')
            .map(({ textContent }) => textContent)
        ).toEqual([keepNumbersOnOneLine(tick)]),
      SETTLED
    );
    await everythingButTheLedgerIn();
    expect(screen.getByTestId('cat21-cat-unit-confirm').textContent).toContain(
      'Not everything on this coin could be read, so there may be more on it than is named below. Try again in a moment, or confirm below.'
    );
    expect(document.body.textContent).not.toContain('and whatever of them leaves');
    expect(screen.getAllByTestId('cat21-asset-consent-checkbox')).toHaveLength(1);
    expect(screen.getByTestId('cat21-asset-consent-checkbox')).toHaveProperty('checked', false);
    expect(isHeld()).toBe(true);
    fireEvent.click(approve());
    await everythingButTheLedgerIn();
    expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
    expect(mocks.sign).not.toHaveBeenCalled();
  }

  it.each(halfReadCases)(
    '$name of more rare sats than a scan lists on a coin $how: one box, for the count and for what could not be checked',
    async ({ request, tick, readHalf }) => {
      moreThanAScanLists();
      readHalf();
      await open(request());
      await expectOnlyTheUnreadBox(tick);
      fireEvent.click(screen.getByTestId('cat21-asset-consent-checkbox'));
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      await signsOnClick();
    },
    30_000
  );

  it.each(halfReadCases)(
    '$name ticked for the count, then a coin $how: the tick does not carry over',
    async ({ request, where, tick, readHalf }) => {
      moreThanAScanLists();
      await open(request());
      fireEvent.click(await boxOfMoreThanListed(where));
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      readHalf();
      fireEvent.click(approve());
      expect(
        await screen.findByText(
          /^What goes along with this transaction changed after you confirmed it\./u,
          undefined,
          SETTLED
        )
      ).toBeDefined();
      await expectOnlyTheUnreadBox(tick);
    },
    30_000
  );

  it.each(halfReadCases)(
    '$name ticked for a coin $how, which then reads as more than the scan lists: the tick does not carry over',
    async ({ request, where, tick, readHalf }) => {
      moreThanAScanLists();
      readHalf();
      await open(request());
      await expectOnlyTheUnreadBox(tick);
      fireEvent.click(screen.getByTestId('cat21-asset-consent-checkbox'));
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      moreThanAScanLists();
      fireEvent.click(approve());
      expect(
        await screen.findByText(
          /^What goes along with this transaction changed after you confirmed it\./u,
          undefined,
          SETTLED
        )
      ).toBeDefined();
      await boxOfMoreThanListed(where);
      expect(screen.getAllByTestId('cat21-asset-consent-checkbox')).toHaveLength(1);
      await everythingButTheLedgerIn();
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
      expect(mocks.sign).not.toHaveBeenCalled();
    },
    30_000
  );

  it('a transfer of more rare sats than a scan lists to the own address: one line, no box, Approve is live', async () => {
    moreThanAScanLists();
    const [[, , toTheOwnAddress]] = staying;
    await open(toTheOwnAddress());
    const lines = await screen.findAllByTestId('cat21-cat-unit-stays-line', undefined, SETTLED);
    expect(lines.map(line => line.textContent)).toEqual([
      keepNumbersOnOneLine('More than 1 000 rare sats are not lost: they stay yours.'),
    ]);
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    expect(screen.queryByTestId('cat21-asset-consent-unread')).toBeNull();
    await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
    await signsOnClick();
  }, 30_000);

  // The bid states 546 sats for a coin of 10,000: a sat at 300 lies inside what it
  // states, one at 5,000 outside, so nobody can say where the bid sends that one.
  it.each([300, 5_000])(
    'a bid that states another value for the coin, the sat %i sats into it: the window says so, and Approve is held',
    async offset => {
      rareSatAt(offset);
      await open({ bid: bidToAccept() });
      const reason = await screen.findByText(
        'This request describes a coin differently than the network does, so nothing was signed.',
        undefined,
        SETTLED
      );
      expect(reason).toBeDefined();
      await waitFor(
        () =>
          expect(screen.getByTestId('cat21-cat-unit-confirm').textContent).toContain(
            keepNumbersOnOneLine('the uncommon sat from block 814800')
          ),
        SETTLED
      );
      expect(document.body.textContent).not.toContain('Checking what sits on');
      // A tick lifts what leaves with the coin, not what the bid is refused for.
      const boxes = screen.queryAllByTestId('cat21-asset-consent-checkbox');
      expect(boxes).toHaveLength(offset === 300 ? 1 : 0);
      boxes.forEach(box => fireEvent.click(box));
      await everythingButTheLedgerIn();
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
      expect(mocks.sign).not.toHaveBeenCalled();
    },
    30_000
  );
});

describe('a bid by hand, which the seller finishes and sends', () => {
  const CAT = parseCatId(CAT_ID);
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
    const gate = {
      current: { assertOpen: () => Promise.resolve(), claim: () => Promise.resolve() },
    };
    const { result, rerender } = renderHook(
      () =>
        useCat21RpcDeps(
          CAT,
          {
            get current(): DeclaredCat21Intent {
              return {
                kind: 'place_bid',
                intent: {
                  catId: CAT,
                  catNumber: 7,
                  expectedCatIds: [CAT],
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
          { current: { requestId: 'bid', isTicked: false } },
          gate,
          { current: [] }
        ),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
        ),
      }
    );
    await waitFor(() => expect(result.current.resolveCatUtxo(CAT)).toBeDefined(), {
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

  it('signs in as one more signature, which knows of an earlier try that may be posted', async () => {
    const open = await dialog();
    const tx = signedBid();
    await expect(postBid(tx, open)).rejects.toThrow('network-error');
    window.localStorage.clear();
    const kept = open.deps.keptBid();
    if (!kept) throw new Error('No bid is kept');
    await expect(open.deps.postBid(kept)).rejects.toThrow('network-error');
    const message = expect.any(String);
    const openOutcome =
      'Your bid could not be posted to the orderbook this time, but an earlier try may be posted. Try again in a moment.';
    expect(mocks.signSession.mock.calls).toEqual([
      [message, { isSignedAlready: true, openOutcome: null }],
      [message, { isSignedAlready: true, openOutcome }],
    ]);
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
        catId: CAT,
        catNumber: 7,
        expectedCatIds: [CAT],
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
  const COIN = { txid: 'aa'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  const SECOND_COIN = { txid: 'ab'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  const SETTLED = { timeout: 8_000 };
  const CALL = 'call-1';
  const WINDOW = 5;
  const MAY_HAVE_BEEN_SENT =
    'The transaction may have been sent. Check your activity before you try again.';
  const MAY_BE_POSTED =
    "The orderbook did not confirm the bid, so it may or may not be posted. Do not bid on this cat again on your own: orderbook_bids does not show bids you placed. Ask the person to check the open bids on the cat's page on cat21.space first.";
  const MAY_BE_PUBLISHED =
    'The orderbook did not confirm the ask, so it may or may not be published.';

  const LOCKED_AFTER =
    'The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.';

  const ANSWERED =
    'The agent already has its answer to this request, so nothing more happens here.';

  /** The wallet's own note of a storage that took too long: no text for a person or an agent. */
  const TIMEOUT_TEXT = 'the storage of the requests did not answer';

  type StorageStep = 'read' | 'note' | 'wallet';

  /** What the window had booked on the day's limit, in turn. */
  let booked: Cat21SpendRequest[];
  let stored: Map<string, unknown>;
  let isStorageFull: boolean;
  /** The session storage answers nothing any more. */
  let isStorageSilent: boolean;
  /** What a read or a note of the request, or a read of the stored wallet, waits for first. */
  let holdStorage: (step: StorageStep) => Promise<void> | undefined;
  let closeListeners: ((windowId: number) => void)[];
  /** What the browser says of the window that was opened last: its own one, or that of a tab. */
  let windowType: 'popup' | 'normal';
  /** How often the agent was told something each time a window was to close. */
  let toldAtClose: number[];

  function isOfRequest(keys: string[]) {
    return keys.some(key => key.startsWith('cat21-request-'));
  }

  /** The service worker's relay, its storage and the agent's port, which outlive a window. */
  async function agentAsks(type: string, payload: Record<string, unknown>) {
    const hears: ((message: unknown) => void)[] = [];
    mocks.sendMessage.mockImplementation((message: unknown) => {
      for (const hear of [...hears]) hear(message);
      return Promise.resolve();
    });
    const answered = vi.fn();
    const requests: ((message: unknown) => void)[] = [];
    const opened = Promise.withResolvers<string>();
    function notAsked(): Promise<never> {
      return Promise.reject(new Error('not asked here'));
    }
    attachNativeHostToPopupRelay({
      port: {
        postMessage: answered,
        onMessage: { addListener: listener => requests.push(listener) },
        onDisconnect: { addListener: () => undefined },
      },
      hello: { readNetwork: () => null, subscribe: () => () => undefined },
      storage: chrome.storage.session,
      triggerPopupOpen(route, urlParams) {
        opened.resolve(`${route}?${urlParams.toString()}`);
        return Promise.resolve({ id: WINDOW });
      },
      onMessage: {
        addListener: listener => hears.push(listener),
        removeListener: listener => hears.splice(hears.indexOf(listener), 1),
      },
      readOnlyProbes: {
        listCatsAtActiveAccount: notAsked,
        readWalletStatus: notAsked,
        readFeeRates: notAsked,
        orderbookAsks: notAsked,
        orderbookBids: notAsked,
        readCat21OrdStatus: notAsked,
      },
      verifyResultBusSender: () => true,
      runAutonomous: notAsked,
      resolveAcceptBid: notAsked,
    });
    requests.forEach(listener => listener({ id: CALL, type, payload }));
    return { answered, address: await opened.promise };
  }

  /**
   * One more window with the page of the request. Its modules are fresh ones, so
   * all it shares with an earlier one is what the browser stores. One that is alone was
   * opened at the request, as the window of an agent is: no page is behind it.
   */
  async function openWindow(
    address: string | { pathname: string; state: unknown },
    { isAlone = false } = {}
  ) {
    vi.resetModules();
    const { openStoredWallet: openInWindow } = await import('@shared/storage/wallet-of-window');
    await openInWindow();
    // Its keys come from the unlock the session names while it starts.
    const { keepUnlockId: keepInWindow } = await import('@app/store/unlock-id');
    keepInWindow(stored.get('walletUnlockId'));
    const { endMissedLock: endInWindow, ...missedLock } = await import('@app/common/missed-lock');
    const { assertSigningOwnWallet: assertBeforeSigning, assertSignedForOwnWallet } = await import(
      '@app/common/assert-signing-own-wallet'
    );
    const { Cat21ConfirmDialogRoute: ConfirmRoute } = await import('./cat21-confirm-route');
    /** The password page takes the place of the route after a lock, as `AccountGate` does it. */
    function Page() {
      const reason = useSyncExternalStore(
        missedLock.subscribeToMissedLock,
        missedLock.missedLockReason
      );
      return reason === null ? <ConfirmRoute /> : <p>{reason}</p>;
    }
    // How often the agent was told something when the person was back, counted before the
    // page they are back on shows.
    let toldWhenLeft: number | null = null;
    function Left() {
      useLayoutEffect(() => {
        toldWhenLeft ??= toAgent().length;
      }, []);
      return <p>Left</p>;
    }
    windowType = isAlone ? 'popup' : 'normal';
    const { container } = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={isAlone ? [address] : ['/', address]}>
          <Routes>
            <Route path="/" element={<Left />} />
            <Route path="*" element={<Page />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const page = within(container);
    return {
      page,
      assertBeforeSigning,
      assertSignedForOwnWallet,
      /** The password was right: the keys come from the unlock of this moment. */
      unlocked() {
        keepInWindow(stored.get('walletUnlockId'));
        act(endInWindow);
      },
      async approvable() {
        const button = await page.findByTestId('cat21-confirmation-approve', undefined, SETTLED);
        await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false), SETTLED);
        return button;
      },
      async cancel() {
        fireEvent.click(await page.findByTestId('cat21-confirmation-reject', undefined, SETTLED));
        await page.findByText('Left', undefined, SETTLED);
      },
      async error() {
        const error = await page.findByTestId('cat21-confirmation-error', undefined, SETTLED);
        return error.textContent;
      },
      left: () => page.findByText('Left', undefined, SETTLED),
      toldWhenLeft: () => toldWhenLeft,
      /** The values stay, nothing is approved any more, and the last button closes. */
      async expectOver() {
        const button = await page.findByTestId('cat21-confirmation-approve', undefined, SETTLED);
        await waitFor(() => expect(button.hasAttribute('disabled')).toBe(true), SETTLED);
        expect(page.getByTestId('cat21-confirmation-agent-answered').textContent).toBe(ANSWERED);
        expect(page.getByTestId('cat21-confirmation-reject').textContent).toBe('Close');
      },
    };
  }

  /** The page of the window that is open is loaded again. */
  function loadAgain(address: string) {
    cleanup();
    return openWindow(address);
  }

  /** What the windows told the service worker for the agent. */
  function toAgent() {
    return answers().filter(message => message.source === 'cat21-result-bus');
  }
  function resultFor(type: string, value: unknown) {
    return { type: `${type}:result`, id: CALL, payload: { ok: false, value } };
  }
  function mayHaveLeft(type: string) {
    if (type === 'cat21_place_bid') return MAY_BE_POSTED;
    return type === 'cat21_create_ask' ? MAY_BE_PUBLISHED : MAY_HAVE_BEEN_SENT;
  }
  function mayBeOut(type: string, txid: string) {
    return resultFor(type, { reason: 'result-unknown', detail: `${txid}: ${mayHaveLeft(type)}` });
  }

  beforeEach(() => {
    policy({ dailyCapSats: 1_000_000 });
    stored = new Map<string, unknown>([
      ['encryptionKey', 'session-key'],
      ['walletUnlockId', `${walletIdOf(storedRoot())}:this unlock`],
    ]);
    isStorageFull = false;
    isStorageSilent = false;
    holdStorage = () => undefined;
    closeListeners = [];
    toldAtClose = [];
    vi.spyOn(window, 'close').mockImplementation(() => void toldAtClose.push(toAgent().length));
    booked = [];
    const { local } = chrome.storage;
    vi.stubGlobal('chrome', {
      ...chrome,
      storage: {
        ...chrome.storage,
        local: {
          ...local,
          async get(keys: string | string[]) {
            await holdStorage('wallet');
            return local.get(keys);
          },
        },
        session: {
          async get(keys: string | string[]) {
            if (isStorageSilent) return new Promise(() => undefined);
            if (isOfRequest([keys].flat())) await holdStorage('read');
            return Object.fromEntries(
              [keys].flat().flatMap(key => (stored.has(key) ? [[key, stored.get(key)]] : []))
            );
          },
          async set(items: Record<string, unknown>) {
            if (isStorageSilent) await new Promise(() => undefined);
            if (isStorageFull) throw new Error('Session storage quota exceeded');
            if (isOfRequest(Object.keys(items))) await holdStorage('note');
            for (const [key, value] of Object.entries(items))
              stored.set(key, structuredClone(value));
          },
          remove(keys: string | string[]) {
            if (isStorageSilent) return new Promise(() => undefined);
            for (const key of [keys].flat()) stored.delete(key);
            return Promise.resolve();
          },
        },
      },
      runtime: {
        ...chrome.runtime,
        // The service worker's spend ledger, which answers at once.
        connect({ name }: { name: string }) {
          const listeners: ((message: unknown) => void)[] = [];
          return {
            postMessage(message: Cat21SpendRequest) {
              if (name === CAT21_LIMITS_PORT) {
                void mocks.limits().then(answer => listeners.forEach(listener => listener(answer)));
                return;
              }
              if (message.kind === 'book-manual') booked.push(message);
              queueMicrotask(() => listeners.forEach(listener => listener({ ok: true, sats: 0 })));
            },
            disconnect: () => undefined,
            onMessage: {
              addListener: (listener: (message: unknown) => void) => listeners.push(listener),
            },
            onDisconnect: { addListener: () => undefined },
          };
        },
      },
      windows: {
        getCurrent: () => Promise.resolve({ type: windowType }),
        onRemoved: {
          addListener: (listener: (windowId: number) => void) => closeListeners.push(listener),
          removeListener: (listener: (windowId: number) => void) =>
            closeListeners.splice(closeListeners.indexOf(listener), 1),
        },
      },
    });
    const outputs = ordOutputFetch({
      [`${COIN.txid}:0`]: answersFor(COIN.value, PAYMENT, [], []),
      [`${SECOND_COIN.txid}:0`]: answersFor(SECOND_COIN.value, PAYMENT, [], []),
      [`${CAT_ID}:0`]: answersFor(546, ORDINALS, [], [`${CAT_ID}i0`]),
    });
    const records = new Map<string, object>([
      [`/inscription/${CAT_ID}i0`, { id: `${CAT_ID}i0`, number: 21, satpoint: `${CAT_ID}:0:0` }],
      // The cat's coin is unspent (`GET /tx/<txid>/outspend/<vout>` of the bitcoin API).
      [`/api/tx/${CAT_ID}/outspend/0`, { spent: false }],
    ]);
    vi.stubGlobal('fetch', (input: string) => {
      const record = records.get(new URL(input).pathname);
      if (!record) return outputs(input);
      return Promise.resolve(
        new Response(JSON.stringify(record), { headers: { 'content-type': 'application/json' } })
      );
    });
    mocks.fetchCat21 = key =>
      Promise.resolve({
        id: key,
        number: 21,
        satpoint: `${CAT_ID}:0:0`,
        address: ORDINALS,
        value: 546,
      });
    mocks.coins = [COIN];
    mocks.note.mockReset().mockResolvedValue(undefined);
    mocks.signSession.mockReset().mockResolvedValue('signature');
    mocks.sign.mockImplementation((psbt: Uint8Array, indexes?: number[]) => {
      const tx = btc.Transaction.fromPSBT(psbt);
      const own = indexes ?? Array.from({ length: tx.inputsLength }, (_, index) => index);
      for (const index of own) {
        tx.updateInput(index, {
          finalScriptWitness: [new Uint8Array([0x30, 0x01]), new Uint8Array(33).fill(2)],
        });
      }
      return Promise.resolve(tx);
    });
  });
  afterEach(() => {
    mocks.sendMessage.mockReset().mockResolvedValue(undefined);
  });

  interface AgentWindow {
    type: string;
    payload(): Record<string, unknown>;
    /** What takes the transaction or the bid out of the wallet. */
    leaves(): ReturnType<typeof vi.fn>;
    /** The txid of what left, or of what the bid becomes once the seller signs. */
    txid(): string;
    /** What the way out answers when it took it, and the agent's result then. */
    taken(): unknown;
  }
  function sent() {
    const [rawTx] = mocks.send.mock.calls[0];
    return spendOf(rawTx).txid;
  }
  const byTransaction = { leaves: () => mocks.send, txid: sent, taken: sent };
  /** A bid on the cat, as the agent asks for it. */
  function bidOnTheCat() {
    return {
      mode: 'manual',
      catId: CAT_ID,
      catNumber: 21,
      bidSats: 21_000,
      sellerPaymentAddress: RECIPIENT,
      feeRate: 2,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
    };
  }
  const windows: [string, AgentWindow][] = [
    [
      'a mint',
      {
        type: 'cat21_mint',
        payload: () => ({ recipient: RECIPIENT, feeRate: 2, mode: 'manual' }),
        ...byTransaction,
      },
    ],
    [
      'a transfer',
      {
        type: 'cat21_transfer',
        payload: () => ({ catId: CAT_ID, recipient: RECIPIENT, feeRate: 2, mode: 'manual' }),
        ...byTransaction,
      },
    ],
    [
      'a bid',
      {
        type: 'cat21_place_bid',
        payload: bidOnTheCat,
        leaves: () => mocks.postBid,
        txid() {
          const [{ rawTx }] = mocks.note.mock.calls[0];
          return spendOf(rawTx).txid;
        },
        taken: () => ({ ok: true }),
      },
    ],
    [
      'a bid to accept',
      { type: 'cat21_accept_bid', payload: () => bidToAccept(), ...byTransaction },
    ],
  ];

  const ask: [string, AgentWindow] = [
    'an ask',
    {
      type: 'cat21_create_ask',
      payload: () => ({
        mode: 'manual',
        catId: CAT_ID,
        priceSats: 100_000,
        paymentAddress: PAYMENT,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
      }),
      leaves: () => mocks.postAsk,
      txid: () => '',
      taken: () => ({ ok: true }),
    },
  ];

  describe.each(windows)('%s', (_name, { type, payload, leaves, txid, taken }) => {
    const maybeOut =
      type === 'cat21_place_bid'
        ? 'The orderbook did not confirm your bid, so it may or may not be posted.'
        : MAY_HAVE_BEEN_SENT;

    it('loaded again after it may have left: Cancel names it, and nothing leaves twice', async () => {
      leaves().mockReturnValue(new Promise(() => undefined));
      const agent = await agentAsks(type, payload());
      const first = await openWindow(agent.address);
      const approve = await first.approvable();
      const label = approve.textContent;
      fireEvent.click(approve);
      await waitFor(() => expect(leaves()).toHaveBeenCalledTimes(1), SETTLED);
      expect(agent.answered).not.toHaveBeenCalled();

      const again = await loadAgain(agent.address);
      const button = await again.page.findByTestId(
        'cat21-confirmation-approve',
        undefined,
        SETTLED
      );
      expect(await again.error()).toBe(maybeOut);
      // Once it is read what the button is for, as before.
      await waitFor(() => expect(button.textContent).toBe(label), SETTLED);
      expect(button.hasAttribute('disabled')).toBe(true);
      await again.cancel();
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(agent.answered).toHaveBeenCalledWith(mayBeOut(type, txid()));
      expect(leaves()).toHaveBeenCalledTimes(1);
    }, 30_000);

    it('loaded again before it is stored: it can be approved, and Cancel refuses it', async () => {
      mocks.sign.mockReturnValue(new Promise(() => undefined));
      const agent = await agentAsks(type, payload());
      const first = await openWindow(agent.address);
      fireEvent.click(await first.approvable());
      await waitFor(() => expect(mocks.sign).toHaveBeenCalledTimes(1), SETTLED);

      const again = await loadAgain(agent.address);
      await again.approvable();
      expect(again.page.queryByTestId('cat21-confirmation-error')).toBeNull();
      await again.cancel();
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(agent.answered).toHaveBeenCalledWith(
        resultFor(type, {
          reason: 'transport-not-trusted-for-autonomous',
          detail: 'user-rejected',
        })
      );
      expect(leaves()).not.toHaveBeenCalled();
    }, 30_000);

    it('approved in two windows at once: one leaves, and the agent hears its result', async () => {
      const way = Promise.withResolvers<unknown>();
      leaves().mockReturnValue(way.promise);
      const agent = await agentAsks(type, payload());
      const both = [await openWindow(agent.address), await openWindow(agent.address)];
      const buttons = [await both[0].approvable(), await both[1].approvable()];
      buttons.forEach(button => fireEvent.click(button));
      await waitFor(() => expect(mocks.sign).toHaveBeenCalledTimes(2), SETTLED);
      const error = await screen.findByTestId('cat21-confirmation-error', undefined, SETTLED);
      expect(error.textContent).toBe(maybeOut);
      expect(leaves()).toHaveBeenCalledTimes(1);
      expect(agent.answered).not.toHaveBeenCalled();

      way.resolve(taken());
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(agent.answered).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ ok: true }) })
      );
      expect(leaves()).toHaveBeenCalledTimes(1);
    }, 30_000);

    it('not signed in a second window while it leaves the first: the first one answers', async () => {
      const signature = Promise.withResolvers<btc.Transaction>();
      const way = Promise.withResolvers<unknown>();
      leaves().mockReturnValue(way.promise);
      mocks.sign.mockReturnValueOnce(signature.promise);
      const agent = await agentAsks(type, payload());
      const both = [await openWindow(agent.address), await openWindow(agent.address)];
      const buttons = [await both[0].approvable(), await both[1].approvable()];
      fireEvent.click(buttons[1]);
      await waitFor(() => expect(mocks.sign).toHaveBeenCalledTimes(1), SETTLED);
      fireEvent.click(buttons[0]);
      await waitFor(() => expect(leaves()).toHaveBeenCalledTimes(1), SETTLED);
      signature.reject(new Error('not signed'));
      await both[1].error();
      expect(toAgent()).toEqual([]);

      way.resolve(taken());
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(agent.answered).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ ok: true }) })
      );
      expect(toAgent()).toHaveLength(1);
    }, 30_000);

    it('over in one window: Cancel in another one answers nothing more', async () => {
      const agent = await agentAsks(type, payload());
      const both = [await openWindow(agent.address), await openWindow(agent.address)];
      await both[0].approvable();
      await both[1].approvable();
      await both[0].cancel();
      await waitFor(() => expect(toAgent()).toHaveLength(1), SETTLED);
      await both[1].cancel();
      expect(toAgent()).toHaveLength(1);
      expect(agent.answered).toHaveBeenCalledTimes(1);
      expect(leaves()).not.toHaveBeenCalled();
    }, 30_000);

    it('closed after it may have left: the agent hears that, with the txid', async () => {
      leaves().mockReturnValue(new Promise(() => undefined));
      const agent = await agentAsks(type, payload());
      const open = await openWindow(agent.address);
      fireEvent.click(await open.approvable());
      await waitFor(() => expect(leaves()).toHaveBeenCalledTimes(1), SETTLED);
      cleanup();
      [...closeListeners].forEach(listener => listener(WINDOW + 1));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(agent.answered).not.toHaveBeenCalled();
      [...closeListeners].forEach(listener => listener(WINDOW));
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(agent.answered).toHaveBeenCalledWith(mayBeOut(type, txid()));
    }, 30_000);

    it.each([
      ['another wallet is stored', false],
      ['its wallet is removed', true],
    ])(
      'may have left, then %s: the agent never hears a refusal',
      async (_then, isRemoved) => {
        leaves().mockReturnValue(new Promise(() => undefined));
        for (const way of ['Cancel', 'closed'] as const) {
          const agent = await agentAsks(type, payload());
          const open = await openWindow(agent.address);
          fireEvent.click(await open.approvable());
          await waitFor(() => expect(leaves()).toHaveBeenCalledTimes(1), SETTLED);
          const again = await loadAgain(agent.address);
          const reject = await again.page.findByTestId(
            'cat21-confirmation-reject',
            undefined,
            SETTLED
          );
          const { stored: wallet } = mocks;
          mocks.stored = { ...wallet, wallet: 'two' };
          if (isRemoved) {
            for (const key of stored.keys())
              if (key.startsWith('cat21-request-')) stored.delete(key);
          }
          if (way === 'Cancel') fireEvent.click(reject);
          else {
            cleanup();
            [...closeListeners].forEach(listener => listener(WINDOW));
          }
          await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
          expect(agent.answered).toHaveBeenCalledWith(
            isRemoved
              ? resultFor(type, { reason: 'result-unknown', detail: mayHaveLeft(type) })
              : mayBeOut(type, txid())
          );
          cleanup();
          mocks.stored = wallet;
          leaves().mockClear();
          mocks.note.mockClear();
        }
      },
      60_000
    );

    it('that cannot be stored does not leave', async () => {
      const agent = await agentAsks(type, payload());
      const open = await openWindow(agent.address);
      const button = await open.approvable();
      isStorageFull = true;
      fireEvent.click(button);
      const error = await open.page.findByTestId('cat21-confirmation-error', undefined, SETTLED);
      expect(error.textContent?.toLowerCase()).toContain('nothing was sent');
      expect(leaves()).not.toHaveBeenCalled();
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(agent.answered).toHaveBeenCalledWith(
        resultFor(type, expect.objectContaining({ reason: 'broadcast-failed' }))
      );
      if (type !== 'cat21_place_bid') {
        expect(error.textContent).toBe(
          'The wallet could not read its own state, so nothing was sent.'
        );
      }
    }, 30_000);

    it('refused once: the agent has its answer, and the window sends nothing any more', async () => {
      mocks.sign.mockRejectedValueOnce(new Error('not signed'));
      const agent = await agentAsks(type, payload());
      const open = await openWindow(agent.address);
      const button = await open.approvable();
      fireEvent.click(button);
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(agent.answered).toHaveBeenCalledWith(
        resultFor(type, expect.objectContaining({ reason: 'broadcast-failed' }))
      );
      await open.expectOver();
      expect(await open.error()).not.toBe('');
      fireEvent.click(button);
      await open.cancel();
      expect(mocks.sign).toHaveBeenCalledTimes(1);
      expect(leaves()).not.toHaveBeenCalled();
      expect(agent.answered).toHaveBeenCalledTimes(1);
    }, 30_000);
  });

  it('approved once another wallet is stored: nothing is signed, and the agent hears why', async () => {
    const mint = { recipient: RECIPIENT, feeRate: 2, mode: 'manual' };
    const agent = await agentAsks('cat21_mint', mint);
    const open = await openWindow(agent.address);
    const approve = await open.approvable();
    mocks.stored = { ...mocks.stored, wallet: 'two' };
    fireEvent.click(approve);
    expect(await open.error()).toBe(nothingSignedText);
    await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
    expect(agent.answered).toHaveBeenCalledWith(
      resultFor('cat21_mint', {
        reason: 'broadcast-failed',
        detail: `sign-failed: ${nothingSignedText}`,
      })
    );
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  }, 30_000);

  it('a mint by hand the wallet does not send: its reason stands beside the notice of an earlier try', async () => {
    mocks.triesTo.mockResolvedValue(['ef'.repeat(32)]);
    const open = await openWindow({
      pathname: RouteUrls.Cat21MintConfirm,
      state: { intent: { recipient: RECIPIENT, feeRate: 2, mode: 'manual' }, madeFor: MADE_FOR },
    });
    // The class of the modules this window runs with.
    const { SendRefusedError: Refused } = await import('@shared/cat21/send-refusals');
    const refusal = new Refused('coin-maybe-spent');
    async function approveAfterTick() {
      const box = await open.page.findByTestId('earlier-try-checkbox', undefined, SETTLED);
      fireEvent.click(box);
      fireEvent.click(await open.approvable());
    }
    mocks.send.mockRejectedValueOnce(refusal);
    await approveAfterTick();
    expect(await open.error()).toBe(refusal.message);
    expect(open.page.getByTestId('earlier-try').textContent).toContain(
      'An earlier transaction to this address may have been sent.'
    );
  }, 30_000);

  it.each([
    ['the earlier ones the window named, after the tick', ['ef'.repeat(32)]],
    ['none without an earlier one', []],
  ])(
    'a mint goes out with %s',
    async (_label, earlier) => {
      mocks.triesTo.mockResolvedValue(earlier);
      const open = await openWindow({
        pathname: RouteUrls.Cat21MintConfirm,
        state: { intent: { recipient: RECIPIENT, feeRate: 2, mode: 'manual' }, madeFor: MADE_FOR },
      });
      if (earlier.length > 0) {
        fireEvent.click(await open.page.findByTestId('earlier-try-checkbox', undefined, SETTLED));
      }
      fireEvent.click(await open.approvable());
      await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1), SETTLED);
      expect(mocks.send).toHaveBeenCalledWith(expect.any(String), { knownTries: earlier });
    },
    30_000
  );

  it('a mint of an agent the wallet does not send: it hears the reason as before', async () => {
    const { urlParams } = await stashCat21Request({
      intent: { recipient: RECIPIENT, feeRate: 2, mode: 'manual' },
      transport: 'mcp-nmh',
      storage: chrome.storage.session,
    });
    const open = await openWindow(`${RouteUrls.Cat21MintConfirm}?${urlParams.toString()}`);
    const { SendRefusedError: Refused } = await import('@shared/cat21/send-refusals');
    const refusal = new Refused('coin-maybe-spent');
    mocks.send.mockRejectedValueOnce(refusal);
    fireEvent.click(await open.approvable());
    expect(await open.error()).toBe(refusal.message);
    await waitFor(() => expect(toAgent()).not.toEqual([]), SETTLED);
    expect(toAgent()).toEqual([
      expect.objectContaining({
        result: { ok: false, value: { reason: 'broadcast-failed', detail: refusal.message } },
      }),
    ]);
  }, 30_000);

  it('an ask: when the window has left, the agent has its answer', async () => {
    const goOn = Promise.withResolvers<void>();
    let isHeld = false;
    const { get } = chrome.storage.session as unknown as { get(k: string): Promise<unknown> };
    Object.assign(chrome.storage.session, {
      get: async (keys: string) => {
        if (isHeld) await goOn.promise;
        return get(keys);
      },
    });
    mocks.postAsk.mockImplementation(() => {
      isHeld = true;
      return Promise.resolve({ ok: true });
    });
    const agent = await agentAsks('cat21_create_ask', {
      mode: 'manual',
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 21_000,
      paymentAddress: PAYMENT,
    });
    const open = await openWindow(agent.address);
    fireEvent.click(await open.approvable());
    const left = open.page.findByText('Left', undefined, SETTLED).then(() => toAgent().length);
    // A window that waits for the storage stays; one that does not is gone long before this.
    await Promise.race([left, new Promise(resolve => setTimeout(resolve, 1_000))]);
    goOn.resolve();
    const whenItLeft = await left;
    await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
    expect({ whenItLeft }).toEqual({ whenItLeft: 1 });
  }, 30_000);

  // The page can end with the way back, and what it has not told the agent by then is lost.
  describe('and the way back', () => {
    describe.each([...windows, ask])('%s', (_name, { type, payload, leaves, txid, taken }) => {
      const rejected = resultFor(type, {
        reason: 'transport-not-trusted-for-autonomous',
        detail: 'user-rejected',
      });

      it('approved: the agent has its result before the window goes back', async () => {
        leaves().mockImplementation(() => Promise.resolve(taken()));
        const agent = await agentAsks(type, payload());
        const open = await openWindow(agent.address);
        fireEvent.click(await open.approvable());
        await open.left();
        expect(open.toldWhenLeft()).toBe(1);
        expect(leaves()).toHaveBeenCalledTimes(1);
        expect(agent.answered).toHaveBeenCalledTimes(1);
        expect(agent.answered).toHaveBeenCalledWith(
          expect.objectContaining({ payload: expect.objectContaining({ ok: true }) })
        );
      }, 30_000);

      it('cancelled: the agent has its refusal before the window goes back', async () => {
        const agent = await agentAsks(type, payload());
        const open = await openWindow(agent.address);
        await open.approvable();
        await open.cancel();
        expect(open.toldWhenLeft()).toBe(1);
        expect(agent.answered).toHaveBeenCalledTimes(1);
        expect(agent.answered).toHaveBeenCalledWith(rejected);
      }, 30_000);

      /** The relay has nothing more to say about the request. */
      function requestIsCleared() {
        return waitFor(() =>
          expect([...stored.keys()].filter(key => key.startsWith('cat21-request-'))).toEqual([])
        );
      }

      /** The window is gone: what it still does reaches nobody, and the browser says so. */
      function closeWindow() {
        mocks.sendMessage.mockReset().mockResolvedValue(undefined);
        cleanup();
        [...closeListeners].forEach(listener => listener(WINDOW));
      }

      it('cancelled and closed in the same moment: the agent has one answer, the refusal', async () => {
        const agent = await agentAsks(type, payload());
        const open = await openWindow(agent.address);
        await open.approvable();
        fireEvent.click(open.page.getByTestId('cat21-confirmation-reject'));
        closeWindow();
        await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
        await requestIsCleared();
        expect(agent.answered.mock.calls).toEqual([[rejected]]);
        expect(leaves()).not.toHaveBeenCalled();
      }, 30_000);

      it('approved and closed the moment it answers: the agent has one answer, the result', async () => {
        leaves().mockImplementation(() => Promise.resolve(taken()));
        const agent = await agentAsks(type, payload());
        const open = await openWindow(agent.address);
        const hear = mocks.sendMessage.getMockImplementation();
        mocks.sendMessage.mockImplementation((message: unknown) => {
          const heard = hear?.(message);
          if (toAgent().includes(message)) closeWindow();
          return heard;
        });
        fireEvent.click(await open.approvable());
        await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
        await requestIsCleared();
        expect(agent.answered.mock.calls).toEqual([
          [expect.objectContaining({ payload: expect.objectContaining({ ok: true }) })],
        ]);
        expect(leaves()).toHaveBeenCalledTimes(1);
      }, 30_000);

      it.each([
        ['is refused', () => Promise.reject(new Error('no receiver'))],
        ['never settles', () => new Promise(() => undefined)],
      ])(
        'approved, and the message to the service worker %s: the agent hears that it may have left',
        async (_way, lost) => {
          leaves().mockImplementation(() => Promise.resolve(taken()));
          const agent = await agentAsks(type, payload());
          const open = await openWindow(agent.address);
          mocks.sendMessage.mockImplementation(lost);
          fireEvent.click(await open.approvable());
          await open.left();
          expect(leaves()).toHaveBeenCalledTimes(1);
          expect(agent.answered).not.toHaveBeenCalled();
          closeWindow();
          await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
          await requestIsCleared();
          expect(agent.answered.mock.calls).toEqual([
            [
              type === 'cat21_create_ask'
                ? resultFor(type, { reason: 'result-unknown', detail: MAY_BE_PUBLISHED })
                : mayBeOut(type, txid()),
            ],
          ]);
        },
        30_000
      );

      it('cancelled, and the message to the service worker is lost: the agent hears the refusal', async () => {
        const agent = await agentAsks(type, payload());
        const open = await openWindow(agent.address);
        await open.approvable();
        mocks.sendMessage.mockImplementation(() => Promise.reject(new Error('no receiver')));
        await open.cancel();
        expect(agent.answered).not.toHaveBeenCalled();
        closeWindow();
        await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
        await requestIsCleared();
        expect(agent.answered.mock.calls).toEqual([[rejected]]);
        expect(leaves()).not.toHaveBeenCalled();
      }, 30_000);

      it('cancelled while the storage says nothing: one answer, and the window goes back', async () => {
        const agent = await agentAsks(type, payload());
        const open = await openWindow(agent.address);
        await open.approvable();
        isStorageSilent = true;
        await open.cancel();
        expect(open.toldWhenLeft()).toBe(1);
        expect(toAgent()).toHaveLength(1);
        expect(agent.answered).toHaveBeenCalledTimes(1);
        expect(agent.answered).toHaveBeenCalledWith(
          resultFor(type, { reason: 'result-unknown', detail: mayHaveLeft(type) })
        );
      }, 30_000);

      it('approved while the storage says nothing: one answer, and nothing leaves unnoted', async () => {
        leaves().mockImplementation(() => Promise.resolve(taken()));
        const agent = await agentAsks(type, payload());
        const open = await openWindow(agent.address);
        const approve = await open.approvable();
        isStorageSilent = true;
        fireEvent.click(approve);
        await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), { timeout: 20_000 });
        expect(leaves()).not.toHaveBeenCalled();
        expect([mocks.sign, mocks.signSession].map(signer => signer.mock.calls)).toEqual([[], []]);
        expect(booked).toEqual([]);
        expect((await open.error())?.toLowerCase()).toContain('nothing was sent');
        await open.cancel();
        expect(toAgent()).toHaveLength(1);
      }, 40_000);
    });

    it('a receiver that never answers holds nothing back', async () => {
      const { urlParams } = await stashCat21Request({
        intent: { recipient: RECIPIENT, feeRate: 2, mode: 'manual' },
        transport: 'mcp-nmh',
        storage: chrome.storage.session,
      });
      mocks.sendMessage.mockReturnValue(new Promise(() => undefined));
      const open = await openWindow(`${RouteUrls.Cat21MintConfirm}?${urlParams.toString()}`);
      await open.approvable();
      await open.cancel();
      expect(open.toldWhenLeft()).toBe(1);
    }, 30_000);
  });

  // The window of an agent is opened at the request itself: no page is behind it to go back to,
  // so it closes. Here the browser does not close it, and everything on the page stays.
  describe.each([...windows, ask])('%s, in a window of its own', (_name, asked) => {
    const { type, payload, leaves, taken } = asked;
    const isAsk = type === 'cat21_create_ask';

    async function twoWindows() {
      const agent = await agentAsks(type, payload());
      const first = await openWindow(agent.address, { isAlone: true });
      const second = await openWindow(agent.address, { isAlone: true });
      return {
        agent,
        first,
        button: await first.approvable(),
        otherButton: await second.approvable(),
      };
    }
    type Two = Awaited<ReturnType<typeof twoWindows>>;

    function signatures() {
      return [mocks.sign, mocks.signSession].map(signer => signer.mock.calls.length);
    }

    /**
     * The request had its answer. More clicks in the same window, one in another window that
     * was open already, and the page built anew, as after the password, all do nothing more.
     */
    async function expectEnded({ agent, first, button, otherButton }: Two, went: number) {
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      const signed = signatures();
      const bookings = booked.length;
      await first.expectOver();
      fireEvent.click(button);
      fireEvent.click(button);
      fireEvent.click(otherButton);
      await waitFor(() => expect(otherButton.hasAttribute('disabled')).toBe(true), SETTLED);
      const again = await loadAgain(agent.address);
      await again.page.findByTestId('cat21-confirm-expired', undefined, SETTLED);
      expect(again.page.queryByTestId('cat21-confirmation-approve')).toBeNull();
      expect(signatures()).toEqual(signed);
      expect(booked).toHaveLength(bookings);
      expect(leaves()).toHaveBeenCalledTimes(went);
      expect(toAgent()).toHaveLength(1);
      expect(agent.answered).toHaveBeenCalledTimes(1);
    }

    it('after success: it closes, and more clicks sign, book and send nothing', async () => {
      leaves().mockImplementation(() => Promise.resolve(taken()));
      const two = await twoWindows();
      fireEvent.click(two.button);
      await waitFor(() => expect(toldAtClose).toEqual([1]), SETTLED);
      await expectEnded(two, 1);
      expect(booked).toHaveLength(isAsk ? 0 : 1);
      expect(two.agent.answered).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ ok: true }) })
      );
    }, 40_000);

    it('after "Cancel": it closes, and nothing is signed, booked or sent', async () => {
      const two = await twoWindows();
      fireEvent.click(two.first.page.getByTestId('cat21-confirmation-reject'));
      await waitFor(() => expect(toldAtClose).toEqual([1]), SETTLED);
      await expectEnded(two, 0);
      expect(mocks.sign).not.toHaveBeenCalled();
      expect(booked).toEqual([]);
      expect(two.agent.answered).toHaveBeenCalledWith(
        resultFor(type, {
          reason: 'transport-not-trusted-for-autonomous',
          detail: 'user-rejected',
        })
      );
    }, 40_000);

    it('after a refusal the agent heard: it says why until its button closes it', async () => {
      if (isAsk) {
        mocks.postAsk.mockResolvedValueOnce({
          ok: false,
          error: { code: 'cat-not-found' },
          mayBePublished: false,
        });
      } else {
        mocks.sign.mockRejectedValueOnce(new Error('not signed'));
      }
      const two = await twoWindows();
      fireEvent.click(two.button);
      expect(await two.first.error()).not.toBe('');
      await waitFor(() => expect(two.agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(toldAtClose).toEqual([]);
      const reject = two.first.page.getByTestId('cat21-confirmation-reject');
      await waitFor(() => expect(reject.hasAttribute('disabled')).toBe(false), SETTLED);
      fireEvent.click(reject);
      await waitFor(() => expect(toldAtClose).toEqual([1]), SETTLED);
      await expectEnded(two, isAsk ? 1 : 0);
      expect(two.agent.answered).toHaveBeenCalledWith(
        resultFor(type, expect.objectContaining({ reason: 'broadcast-failed' }))
      );
    }, 40_000);

    /** The ways a step of the storage fails. What comes after the limit counts as no answer. */
    const failures = [
      ['is refused', () => Promise.reject(new Error('the storage refuses'))],
      ['never answers', () => new Promise<void>(() => undefined)],
      ['answers after the limit', (late: Promise<void>) => late],
    ] as const;
    type Failure = (typeof failures)[number][1];

    /** From the click on, the step fails that `isHeld` picks, until the agent has its answer. */
    async function clickWhileHeld(
      { agent, first, button }: Two,
      click: 'approve' | 'cancel',
      failure: Failure,
      isHeld: (step: StorageStep) => boolean
    ) {
      const late = Promise.withResolvers<void>();
      const held = vi.fn(() => failure(late.promise));
      holdStorage = step => (isHeld(step) ? held() : undefined);
      fireEvent.click(
        click === 'approve' ? button : first.page.getByTestId('cat21-confirmation-reject')
      );
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(held).toHaveBeenCalled();
      holdStorage = () => undefined;
      late.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(document.body.textContent).not.toContain(TIMEOUT_TEXT);
      expect(JSON.stringify(agent.answered.mock.calls)).not.toContain(TIMEOUT_TEXT);
    }

    /** Picks the given one of these steps, counted from the click. */
    function onlyThe(nth: number, picked: StorageStep) {
      let seen = 0;
      return (step: StorageStep) => {
        if (step !== picked) return false;
        seen += 1;
        return seen === nth;
      };
    }

    async function expectNotSent(two: Two, value: unknown, went = { signed: 0, booked: 0 }) {
      expect(signatures()).toEqual([went.signed, 0]);
      expect(booked).toHaveLength(went.booked);
      expect(two.agent.answered).toHaveBeenCalledWith(resultFor(type, value));
      expect((await two.first.error())?.toLowerCase()).toContain('nothing was sent');
      await expectEnded(two, 0);
    }
    const notSent = { reason: 'broadcast-failed', detail: expect.any(String) };
    const nobodyKnows = { reason: 'result-unknown', detail: mayHaveLeft(type) };

    it.each(failures)(
      'approved, and only the read at the click %s: nothing is signed, booked or sent',
      async (_way, failure) => {
        const two = await twoWindows();
        await clickWhileHeld(two, 'approve', failure, onlyThe(1, 'read'));
        await expectNotSent(two, notSent);
      },
      40_000
    );

    // An ask books nothing, so its next read is the one of its claim.
    it.each(isAsk ? [] : failures)(
      'approved, and only the read before the booking %s: nothing is signed, booked or sent',
      async (_way, failure) => {
        const two = await twoWindows();
        await clickWhileHeld(two, 'approve', failure, onlyThe(2, 'read'));
        await expectNotSent(two, notSent);
      },
      40_000
    );

    // A claim names the signed transaction, so that one is signed and booked. An ask is
    // claimed before its session is signed.
    it.each([
      ['read', isAsk ? 2 : 3],
      ['note', 1],
    ] as const)(
      'approved, and only the %s of its claim is refused: nothing is sent',
      async (step, nth) => {
        const two = await twoWindows();
        await clickWhileHeld(two, 'approve', failures[0][1], onlyThe(nth, step));
        await expectNotSent(
          two,
          notSent,
          isAsk ? { signed: 0, booked: 0 } : { signed: 1, booked: 1 }
        );
      },
      40_000
    );

    it('approved, and every read is refused: nothing is signed, booked or sent', async () => {
      const two = await twoWindows();
      await clickWhileHeld(two, 'approve', failures[0][1], step => step === 'read');
      await expectNotSent(two, nobodyKnows);
    }, 40_000);

    it.each(failures)(
      'cancelled, and the read of the request %s: it closes, and the outcome is unknown',
      async (_way, failure) => {
        const two = await twoWindows();
        await clickWhileHeld(two, 'cancel', failure, onlyThe(1, 'read'));
        await waitFor(() => expect(toldAtClose).toEqual([1]), SETTLED);
        expect(two.agent.answered).toHaveBeenCalledWith(resultFor(type, nobodyKnows));
        await expectEnded(two, 0);
        expect(signatures()).toEqual([0, 0]);
        expect(booked).toEqual([]);
      },
      40_000
    );

    describe.each(failures.slice(1))('the read of the stored wallet %s', (_way, failure) => {
      function isWallet(step: StorageStep) {
        return step === 'wallet';
      }
      function forgetRequest() {
        for (const key of [...stored.keys()]) if (isOfRequest([key])) stored.delete(key);
      }

      it('approved: nothing is signed, booked or sent', async () => {
        const two = await twoWindows();
        await clickWhileHeld(two, 'approve', failure, isWallet);
        await expectNotSent(two, notSent);
      }, 40_000);

      it('approved with its request gone: nothing is signed, booked or sent', async () => {
        const two = await twoWindows();
        forgetRequest();
        await clickWhileHeld(two, 'approve', failure, isWallet);
        await expectNotSent(two, nobodyKnows);
      }, 40_000);

      it('cancelled with its request gone: it closes, and the outcome is unknown', async () => {
        const two = await twoWindows();
        forgetRequest();
        await clickWhileHeld(two, 'cancel', failure, isWallet);
        await waitFor(() => expect(toldAtClose).toEqual([1]), SETTLED);
        expect(two.agent.answered).toHaveBeenCalledWith(resultFor(type, nobodyKnows));
        await expectEnded(two, 0);
        expect(signatures()).toEqual([0, 0]);
        expect(booked).toEqual([]);
      }, 40_000);
    });

    describe('the end of its time', () => {
      const left = type === 'cat21_place_bid' || isAsk ? 'published' : 'sent';
      const NO_LONGER_WAITS = `The agent is no longer waiting for this request, so nothing was ${left}. Ask the agent to try again if you still want this.`;
      const NOT_ANSWERED = `The person did not answer in time, so nothing was ${left} for this request. Ask them before you call again.`;
      const TIMERS = { shouldAdvanceTime: true } as const;

      beforeEach(() => {
        vi.useFakeTimers(TIMERS);
        return () => vi.useRealTimers();
      });

      /** The window of a request that arrived now, and the way to a moment after that. */
      async function openAtArrival() {
        const arrivedAt = Date.now();
        const agent = await agentAsks(type, payload());
        const open = await openWindow(agent.address, { isAlone: true });
        const button = await open.approvable();
        async function until(ms: number) {
          await act(() => vi.advanceTimersByTimeAsync(arrivedAt + ms - Date.now()));
        }
        return { agent, open, button, until };
      }

      async function expectToldOver({ page }: Awaited<ReturnType<typeof openWindow>>) {
        const told = await page.findByTestId(
          'cat21-confirmation-agent-answered',
          undefined,
          SETTLED
        );
        await waitFor(() => expect(told.textContent).toBe(NO_LONGER_WAITS), SETTLED);
        const approve = page.getByTestId('cat21-confirmation-approve');
        await waitFor(() => expect(approve.hasAttribute('disabled')).toBe(true), SETTLED);
        const reject = page.getByTestId('cat21-confirmation-reject');
        await waitFor(() => expect(reject.hasAttribute('disabled')).toBe(false), SETTLED);
        expect(reject.textContent).toBe('Close');
        expect(page.queryByTestId('cat21-confirmation-error')).toBeNull();
        return reject;
      }

      it('while it is open: it says so, nothing is approved, and Close closes it', async () => {
        const { agent, open, button, until } = await openAtArrival();
        await until(50_100);
        const reject = await expectToldOver(open);
        expect(agent.answered.mock.calls).toEqual([
          [resultFor(type, { reason: 'broadcast-failed', detail: NOT_ANSWERED })],
        ]);
        fireEvent.click(button);
        fireEvent.click(reject);
        await waitFor(() => expect(toldAtClose).toEqual([0]), SETTLED);
        expect(signatures()).toEqual([0, 0]);
        expect(booked).toEqual([]);
        expect(leaves()).not.toHaveBeenCalled();
        expect(toAgent()).toEqual([]);
      }, 40_000);

      it('then loaded again: it says so, and expired only once its window is closed', async () => {
        const { agent, until } = await openAtArrival();
        await until(50_100);
        const again = await loadAgain(agent.address);
        const told = await again.page.findByTestId('cat21-confirm-over', undefined, SETTLED);
        expect(told.textContent).toBe(NO_LONGER_WAITS);
        [...closeListeners].forEach(listener => listener(WINDOW));
        await waitFor(() => expect([...stored.keys()].some(key => isOfRequest([key]))).toBe(false));
        const later = await loadAgain(agent.address);
        await later.page.findByTestId('cat21-confirm-expired', undefined, SETTLED);
      }, 40_000);

      it('approved before it, signed past it: nothing leaves, and both hear so', async () => {
        const past = Promise.withResolvers<void>();
        const { agent, open, button, until } = await openAtArrival();
        await until(49_000);
        const waits = vi.fn(() => past.promise);
        if (isAsk) {
          // An ask is claimed before anything is signed: the read of its claim takes long.
          const isClaim = onlyThe(2, 'read');
          holdStorage = step => (isClaim(step) ? waits() : undefined);
        } else {
          const sign = mocks.sign.getMockImplementation();
          mocks.sign.mockImplementation(async (psbt: Uint8Array, indexes?: number[]) => {
            await waits();
            return sign?.(psbt, indexes);
          });
        }
        fireEvent.click(button);
        await waitFor(() => expect(waits).toHaveBeenCalledTimes(1), SETTLED);
        await until(50_100);
        past.resolve();
        await expectToldOver(open);
        expect(leaves()).not.toHaveBeenCalled();
        expect(toAgent()).toEqual([]);
        expect(agent.answered.mock.calls).toEqual([
          [resultFor(type, { reason: 'broadcast-failed', detail: NOT_ANSWERED })],
        ]);
      }, 40_000);

      if (type === 'cat21_place_bid') {
        it('signed in past it: nothing is published, and its coins stay free', async () => {
          window.localStorage.clear();
          const past = Promise.withResolvers<string>();
          const { agent, open, button, until } = await openAtArrival();
          await until(49_000);
          mocks.signSession.mockReturnValue(past.promise);
          fireEvent.click(button);
          await waitFor(() => expect(mocks.signSession).toHaveBeenCalledTimes(1), SETTLED);
          await until(50_100);
          past.resolve('signature');
          await expectToldOver(open);
          expect(mocks.note).not.toHaveBeenCalled();
          expect(leaves()).not.toHaveBeenCalled();
          expect(agent.answered.mock.calls).toEqual([
            [resultFor(type, { reason: 'broadcast-failed', detail: NOT_ANSWERED })],
          ]);
        }, 40_000);
      }

      it('about to leave right before it: it leaves, and the agent hears so', async () => {
        const way = Promise.withResolvers<unknown>();
        leaves().mockReturnValue(way.promise);
        const { agent, open, button, until } = await openAtArrival();
        fireEvent.click(button);
        await waitFor(() => expect(leaves()).toHaveBeenCalledTimes(1), SETTLED);
        await until(55_000);
        expect(agent.answered).not.toHaveBeenCalled();
        expect(open.page.queryByText(NO_LONGER_WAITS)).toBeNull();
        way.resolve(taken());
        await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
        expect(agent.answered).toHaveBeenCalledWith(
          expect.objectContaining({ payload: expect.objectContaining({ ok: true }) })
        );
      }, 40_000);

      it('may have left in another window: this one never says that nothing was', async () => {
        leaves().mockReturnValue(new Promise(() => undefined));
        const { agent, open, until } = await openAtArrival();
        const other = await openWindow(agent.address, { isAlone: true });
        fireEvent.click(await other.approvable());
        await waitFor(() => expect(leaves()).toHaveBeenCalledTimes(1), SETTLED);
        await until(55_000);
        expect(agent.answered).not.toHaveBeenCalled();
        expect(open.page.queryByText(NO_LONGER_WAITS)).toBeNull();
        const again = await loadAgain(agent.address);
        await again.page.findByTestId('cat21-confirmation-reject', undefined, SETTLED);
        expect(again.page.queryByText(NO_LONGER_WAITS)).toBeNull();
      }, 40_000);
    });

    it('cancelled while another window still checks: that one signs and books nothing', async () => {
      const { agent, first, otherButton } = await twoWindows();
      const { limits } = mocks;
      const goOn = Promise.withResolvers<void>();
      const read = vi.fn(async () => {
        await goOn.promise;
        return limits();
      });
      mocks.limits = read;
      fireEvent.click(otherButton);
      await waitFor(() => expect(read).toHaveBeenCalled(), SETTLED);
      fireEvent.click(first.page.getByTestId('cat21-confirmation-reject'));
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      goOn.resolve();
      const others = within(otherButton.closest('body > div') ?? document.body);
      await waitFor(
        () =>
          expect(others.getByTestId('cat21-confirmation-reject').hasAttribute('disabled')).toBe(
            false
          ),
        SETTLED
      );
      expect(otherButton.hasAttribute('disabled')).toBe(true);
      expect(mocks.sign).not.toHaveBeenCalled();
      expect(booked).toEqual([]);
      expect(leaves()).not.toHaveBeenCalled();
      expect(toAgent()).toHaveLength(1);
    }, 40_000);
  });

  it.each(windows)(
    '%s, loaded again while it signs: it is approved once more, and one leaves',
    async (_name, { type, payload, leaves, taken }) => {
      const signature = Promise.withResolvers<btc.Transaction>();
      const signNow = mocks.sign.getMockImplementation();
      mocks.sign.mockImplementationOnce(async (psbt: Uint8Array, indexes?: number[]) => {
        await signature.promise;
        return signNow?.(psbt, indexes);
      });
      leaves().mockImplementation(() => Promise.resolve(taken()));
      const agent = await agentAsks(type, payload());
      const first = await openWindow(agent.address, { isAlone: true });
      fireEvent.click(await first.approvable());
      await waitFor(() => expect(mocks.sign).toHaveBeenCalledTimes(1), SETTLED);
      const again = await loadAgain(agent.address);
      fireEvent.click(await again.approvable());
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      signature.resolve(new btc.Transaction());
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(leaves()).toHaveBeenCalledTimes(1);
      expect(toAgent()).toHaveLength(1);
      expect(agent.answered).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ ok: true }) })
      );
    },
    40_000
  );

  describe('locked while it signs, and unlocked elsewhere', () => {
    const dialogs: Record<string, string> = {
      cat21_mint: RouteUrls.Cat21MintConfirm,
      cat21_transfer: RouteUrls.Cat21TransferConfirm,
      cat21_accept_bid: RouteUrls.Cat21AcceptBidConfirm,
      cat21_place_bid: RouteUrls.Cat21BuyConfirm,
    };

    /** The first signature is made in one unlock and ends in the next one. */
    async function approveAndLock(open: Awaited<ReturnType<typeof openWindow>>) {
      const hasBegun = Promise.withResolvers<void>();
      const device = Promise.withResolvers<void>();
      const signNow = mocks.sign.getMockImplementation();
      const signedFor = {
        ...MADE_FOR,
        isAccountNamedByRequest: false,
        isNetworkNamedBySite: false,
      };
      // As `useSignBitcoinTx`: it looks at the lock right before the signature and right after it.
      mocks.sign.mockImplementation(async (psbt: Uint8Array, indexes?: number[]) => {
        const unlock = await open.assertBeforeSigning(signedFor);
        hasBegun.resolve();
        await device.promise;
        const signed = await signNow?.(psbt, indexes);
        await open.assertSignedForOwnWallet(signedFor, unlock);
        return signed;
      });
      fireEvent.click(await open.approvable());
      await hasBegun.promise;
      stored.set('walletUnlockId', `${walletIdOf(storedRoot())}:the next unlock`);
      device.resolve();
      await open.page.findByText(LOCKED_AFTER, undefined, SETTLED);
    }

    it.each(windows)(
      '%s of an agent: nothing leaves, it hears so once, and the password brings no second try',
      async (_name, { type, payload, leaves, taken }) => {
        leaves().mockImplementation(() => Promise.resolve(taken()));
        const agent = await agentAsks(type, payload());
        const open = await openWindow(agent.address);
        await approveAndLock(open);
        await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
        expect(agent.answered).toHaveBeenCalledWith(
          resultFor(type, { reason: 'broadcast-failed', detail: `sign-failed: ${LOCKED_AFTER}` })
        );
        // The booking comes before the signature, and stays.
        expect(booked).toHaveLength(1);

        open.unlocked();
        await open.page.findByTestId('cat21-confirm-expired', undefined, SETTLED);
        expect(open.page.queryByTestId('cat21-confirmation-approve')).toBeNull();
        expect(mocks.sign).toHaveBeenCalledTimes(1);
        expect(leaves()).not.toHaveBeenCalled();
        expect(toAgent()).toHaveLength(1);
      },
      40_000
    );

    it.each(windows)(
      '%s by hand: nothing leaves, and approved once more after the password, one leaves',
      async (_name, { type, payload, leaves, taken }) => {
        leaves().mockImplementation(() => Promise.resolve(taken()));
        const open = await openWindow({
          pathname: dialogs[type],
          state: { intent: payload(), madeFor: MADE_FOR },
        });
        await approveAndLock(open);
        expect(leaves()).not.toHaveBeenCalled();
        expect(booked).toHaveLength(1);

        open.unlocked();
        fireEvent.click(await open.approvable());
        await waitFor(() => expect(leaves()).toHaveBeenCalledTimes(1), SETTLED);
        expect(mocks.sign).toHaveBeenCalledTimes(2);
        // What the first try booked is not taken back.
        expect(booked).toHaveLength(2);
        expect(toAgent()).toEqual([]);
      },
      40_000
    );
  });

  it.each([
    ['never answers', () => new Promise<void>(() => undefined), ''],
    ['refuses', () => Promise.reject(new Error('quota exceeded')), ': quota exceeded'],
  ])(
    'a window whose request the storage %s: it says so, and the agent hears that nobody knows',
    async (_way, failure, reason) => {
      const mint = { recipient: RECIPIENT, feeRate: 2, mode: 'manual' };
      const agent = await agentAsks('cat21_mint', mint);
      holdStorage = step => (step === 'read' ? failure() : undefined);
      const open = await openWindow(agent.address, { isAlone: true });
      const page = await open.page.findByTestId('cat21-confirm-storage-error', undefined, SETTLED);
      expect(page.textContent).toBe(`Could not read request from storage${reason}`);
      [...closeListeners].forEach(listener => listener(WINDOW));
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      expect(agent.answered).toHaveBeenCalledWith(
        resultFor('cat21_mint', { reason: 'result-unknown', detail: MAY_HAVE_BEEN_SENT })
      );
    },
    30_000
  );

  it('refused once: the notice of an earlier try takes no tick any more', async () => {
    mocks.triesTo.mockResolvedValue(['ef'.repeat(32)]);
    mocks.sign.mockRejectedValueOnce(new Error('not signed'));
    const agent = await agentAsks('cat21_mint', {
      recipient: RECIPIENT,
      feeRate: 2,
      mode: 'manual',
    });
    const open = await openWindow(agent.address);
    const box = await open.page.findByTestId('earlier-try-checkbox', undefined, SETTLED);
    expect(box.matches(':disabled')).toBe(false);
    fireEvent.click(box);
    fireEvent.click(await open.approvable());
    await open.expectOver();
    expect(open.page.getByTestId('earlier-try-checkbox').matches(':disabled')).toBe(true);
  }, 30_000);

  it('a tab with the request, and no page behind it, is not closed', async () => {
    const agent = await agentAsks('cat21_mint', {
      recipient: RECIPIENT,
      feeRate: 2,
      mode: 'manual',
    });
    const open = await openWindow(agent.address, { isAlone: true });
    windowType = 'normal';
    await open.approvable();
    const reject = open.page.getByTestId('cat21-confirmation-reject');
    fireEvent.click(reject);
    await open.expectOver();
    await waitFor(() => expect(reject.hasAttribute('disabled')).toBe(false), SETTLED);
    expect(agent.answered).toHaveBeenCalledTimes(1);
    expect(toldAtClose).toEqual([]);
  }, 30_000);

  it.each([
    ['published', { ok: true }],
    ['not confirmed', { ok: false, error: { code: 'network-error' }, mayBePublished: true }],
  ])(
    'an ask %s: the agent hears it once, and the window publishes nothing more',
    async (_name, outcome) => {
      mocks.postAsk.mockResolvedValue(outcome);
      const agent = await agentAsks('cat21_create_ask', {
        mode: 'manual',
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        priceSats: 21_000,
        paymentAddress: PAYMENT,
      });
      const both = [await openWindow(agent.address), await openWindow(agent.address)];
      const buttons = [await both[0].approvable(), await both[1].approvable()];
      fireEvent.click(buttons[0]);
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      const [[{ payload }]] = agent.answered.mock.calls;
      expect(payload.ok).toBe(outcome.ok);
      fireEvent.click(buttons[0]);
      fireEvent.click(buttons[1]);
      await both[1].expectOver();
      expect(both[1].page.queryByTestId('cat21-confirmation-error')).toBeNull();
      if (!outcome.ok) await both[0].expectOver();
      expect(screen.queryByText(/may have been sent/u)).toBeNull();
      await both[1].cancel();
      expect(JSON.stringify(payload)).not.toContain('may have been sent');
      expect(mocks.postAsk).toHaveBeenCalledTimes(1);
      expect(agent.answered).toHaveBeenCalledTimes(1);
    },
    30_000
  );

  describe('a bid and the orderbook', () => {
    async function bidWith(answer: unknown) {
      mocks.postBid.mockResolvedValue(answer);
      const agent = await agentAsks('cat21_place_bid', bidOnTheCat());
      const open = await openWindow(agent.address);
      fireEvent.click(await open.approvable());
      await waitFor(() => expect(agent.answered).toHaveBeenCalledTimes(1), SETTLED);
      return { agent, open };
    }

    it('that does not confirm it: the agent hears that, and not to bid again by itself', async () => {
      const { agent, open } = await bidWith({ ok: false, error: { code: 'network-error' } });
      expect(agent.answered).toHaveBeenCalledWith(
        resultFor('cat21_place_bid', {
          reason: 'result-unknown',
          detail: `bid-post-failed: network-error. ${MAY_BE_POSTED}`,
        })
      );
      await open.expectOver();
      expect(await open.error()).toBe(
        'The orderbook did not confirm your bid, so it may or may not be posted.'
      );
    }, 30_000);

    it('that surely refuses it: the agent hears its reason as it is', async () => {
      const { agent, open } = await bidWith({ ok: false, error: { code: 'ord-lookup-failed' } });
      expect(agent.answered).toHaveBeenCalledWith(
        resultFor('cat21_place_bid', {
          reason: 'broadcast-failed',
          detail:
            'bid-post-failed: ord-lookup-failed. The orderbook did not take the bid, so it is not posted. Try again in a moment; the same request posts the same signed bid.',
        })
      );
      await open.expectOver();
      expect(await open.error()).toBe(
        'The orderbook did not take your bid, so it is not posted. It could not check the cat just now.'
      );
    }, 30_000);

    it('a person bids for themselves: the window keeps its sentence, and takes another click', async () => {
      mocks.postBid.mockResolvedValue({ ok: false, error: { code: 'network-error' } });
      const open = await openWindow({
        pathname: RouteUrls.Cat21BuyConfirm,
        state: { intent: bidOnTheCat(), madeFor: MADE_FOR },
      });
      fireEvent.click(await open.approvable());
      expect(await open.error()).toBe(
        'The orderbook did not confirm your bid, so it may or may not be posted. Approve again to post the same bid.'
      );
      fireEvent.click(await open.approvable());
      await waitFor(() => expect(mocks.postBid).toHaveBeenCalledTimes(2), SETTLED);
      const [[first], [second]] = mocks.postBid.mock.calls;
      expect(second.psbtBase64).toBe(first.psbtBase64);
      expect(open.page.queryByTestId('cat21-confirmation-agent-answered')).toBeNull();
    }, 30_000);

    it('asked for again after one it did not confirm: booked again, and both spend the coin of the cat', async () => {
      await bidWith({ ok: false, error: { code: 'network-error' } });
      cleanup();
      mocks.coins = [SECOND_COIN];
      await bidWith({ ok: true });
      const inputs = booked.map(ask => {
        if (ask.kind !== 'book-manual') throw new Error('nothing was booked');
        const tx = btc.Transaction.fromPSBT(hex.decode(ask.psbtHex));
        return [0, 1].map(index => hex.encode(tx.getInput(index).txid ?? new Uint8Array()));
      });
      expect(inputs).toEqual([
        [CAT_ID, COIN.txid],
        [CAT_ID, SECOND_COIN.txid],
      ]);
    }, 30_000);
  });
});

/**
 * "My cats" leaves its answer about a cat in this window: under the key the dialog reads too, for
 * the life of the window, and in the cache of the requests for an hour.
 */
describe('a cat that moved after “My cats” was shown in the same window', () => {
  const OLD = 'b1'.repeat(32);
  const NEW = 'b2'.repeat(32);
  const COIN = { txid: 'aa'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  const SETTLED = { timeout: 8_000 };

  /** The transaction whose first output holds the cat. */
  let liesAt = OLD;
  /** What an answer of cat21-ord about the cat waits for. */
  let catAnswer: Promise<void>;
  /** Whether cat21-ord fails when it is asked about the cat. */
  let isCatUnread: boolean;
  /** Whether the bitcoin API and the indexes say already that the old coin is spent. */
  let isOldCoinSpent: boolean;

  /** cat21-ord, as the wallet's own client asks it. */
  async function cat21Ord(url: string) {
    const { pathname } = new URL(url);
    if (pathname.startsWith('/address/')) {
      return { data: { cats: pathname.endsWith(ORDINALS) ? [`${CAT_ID}i0`] : [] } };
    }
    if (pathname.startsWith('/output/')) {
      return { data: { value: 546, indexed: true, cats: [`${CAT_ID}i0`] } };
    }
    if (pathname !== `/cat/${CAT_ID}i0`) throw new Error(`not asked here: ${url}`);
    await catAnswer;
    if (isCatUnread) throw new Error('no answer');
    return {
      data: {
        id: `${CAT_ID}i0`,
        number: 21,
        satpoint: `${liesAt}:0:0`,
        address: ORDINALS,
        content_type: null,
        height: 900_000,
        fee: 546,
        weight: 705,
        value: 546,
        block_hash: 'ff'.repeat(32),
        timestamp: 1_700_000_000,
      },
    };
  }

  beforeEach(async () => {
    const real =
      await vi.importActual<typeof import('@leather.io/services')>('@leather.io/services');
    real.initServicesContainer({
      env: servicesEnvironment(),
      cacheService: ExtensionHttpCacheService,
      settingsService: class {
        getSettings(): UserSettings {
          return {
            quoteCurrency: 'USD',
            network: defaultNetworksKeyedById.mainnet,
            assetVisibility: {},
          };
        }
      },
    });
    mocks.ord = real.getCat21OrdApiClient();
    vi.spyOn(axios, 'get').mockImplementation(cat21Ord);
    queryClient.clear();
    liesAt = OLD;
    catAnswer = Promise.resolve();
    isCatUnread = false;
    isOldCoinSpent = true;
    policy({ dailyCapSats: 1_000_000 });
    mocks.coins = [COIN];
    mocks.sign.mockReturnValue(new Promise(() => undefined));
    mocks.postAsk.mockResolvedValue({ ok: true });
    const onCat = answersFor(546, ORDINALS, [], [`${CAT_ID}i0`]);
    const outputs = ordOutputFetch({
      [`${COIN.txid}:0`]: answersFor(COIN.value, PAYMENT, [], []),
      [`${OLD}:0`]: onCat,
      [`${NEW}:0`]: onCat,
    });
    // The service worker answers at once: the limits, the day's spend and each booking.
    vi.stubGlobal('chrome', {
      ...chrome,
      runtime: {
        ...chrome.runtime,
        connect({ name }: { name: string }) {
          const listeners: ((message: unknown) => void)[] = [];
          return {
            async postMessage() {
              const isLimits = name === CAT21_LIMITS_PORT;
              const answer = isLimits ? await mocks.limits() : { ok: true, sats: 0 };
              listeners.forEach(listener => listener(answer));
            },
            disconnect: () => undefined,
            onMessage: {
              addListener: (listener: (message: unknown) => void) => listeners.push(listener),
            },
            onDisconnect: { addListener: () => undefined },
          };
        },
      },
    });
    vi.stubGlobal('fetch', (input: string) => {
      const records = new Map<string, object>([
        [
          `/inscription/${CAT_ID}i0`,
          { id: `${CAT_ID}i0`, number: 21, satpoint: `${isOldCoinSpent ? NEW : OLD}:0:0` },
        ],
        [`/api/tx/${OLD}/outspend/0`, { spent: isOldCoinSpent }],
        [`/api/tx/${NEW}/outspend/0`, { spent: false }],
      ]);
      const record = records.get(new URL(input).pathname);
      if (!record) return outputs(input);
      return Promise.resolve(
        new Response(JSON.stringify(record), { headers: { 'content-type': 'application/json' } })
      );
    });
  });
  afterEach(() => {
    queryClient.clear();
    mocks.ord = null;
    vi.mocked(axios.get).mockRestore();
  });

  /** The list shows the cat where it is, the person leaves it, and the cat moves. */
  async function listedThenMoved(secondsAgo = 0) {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Cat21List emptyText="No cats" />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await screen.findByText(/#21\b/u, undefined, SETTLED);
    cleanup();
    queryClient.setQueriesData({ queryKey: ['cat21-ord-cat'] }, answer => answer, {
      updatedAt: Date.now() - secondsAgo * 1_000,
    });
    liesAt = NEW;
  }
  async function openDialog(request: Partial<RouteMocks['request']>) {
    mocks.request = { mode: 'manual', transport: 'popup', ...request };
    renderRoute(queryClient);
    return screen.findByTestId('cat21-confirmation-approve', undefined, SETTLED);
  }
  /** The transaction that holds the coin the first signature spends first. */
  function signedCoin() {
    expect(mocks.sign).toHaveBeenCalled();
    const [psbt] = mocks.sign.mock.calls[0];
    return hex.encode(btc.Transaction.fromPSBT(psbt).getInput(0).txid ?? new Uint8Array());
  }

  const TRADE = {
    mode: 'manual',
    catId: CAT_ID,
    expectedCatIds: [CAT_ID],
    expectedInscriptionIds: [],
  };
  const actions: [string, Partial<RouteMocks['request']>, () => string][] = [
    ['a transfer', { catId: CAT_ID }, signedCoin],
    [
      'a bid',
      {
        path: RouteUrls.Cat21BuyConfirm,
        bid: {
          ...TRADE,
          catNumber: 21,
          bidSats: 21_000,
          sellerPaymentAddress: RECIPIENT,
          feeRate: 2,
        },
      },
      signedCoin,
    ],
    [
      'an ask',
      {
        path: RouteUrls.Cat21CreateAskConfirm,
        bid: { ...TRADE, priceSats: 21_000, paymentAddress: PAYMENT },
      },
      () => mocks.postAsk.mock.calls[0][0].request.catTxid,
    ],
  ];
  // The hook behind the dialog takes the list's answer for a current one for 30 seconds.
  describe.each([0, 31])('%i seconds ago', secondsAgo => {
    it.each(actions)(
      '%s uses the coin it is on now',
      async (_name, request, usedCoin) => {
        await listedThenMoved(secondsAgo);
        const approve = await openDialog(request);
        await waitFor(() => expect(approve.hasAttribute('disabled')).toBe(false), SETTLED);
        fireEvent.click(approve);
        await waitFor(() => expect(usedCoin()).toBe(NEW), SETTLED);
      },
      30_000
    );
  });

  const SALE_NOT_KNOWN =
    'What you receive is not known yet, because the cat could not be read. This window tries again by itself, so you can leave it open.';
  it.each(actions)(
    '%s says that the cat could not be read, and uses the coin it is on once it can',
    async (name, request, usedCoin) => {
      await listedThenMoved();
      isCatUnread = true;
      // Nothing else holds the old coin back.
      isOldCoinSpent = false;
      const approve = await openDialog(request);
      const isSale = name === 'an ask';
      const tryAgain = await screen.findByTestId(
        isSale ? 'cat21-confirmation-try-again' : 'cat21-funding-notice-try-again',
        undefined,
        SETTLED
      );
      const reason = screen.getByTestId(
        isSale ? 'cat21-confirmation-held' : 'cat21-funding-notice-reason'
      );
      if (isSale) expect(reason.textContent).toBe(SALE_NOT_KNOWN);
      else expect(reason.textContent).not.toBe('');
      expect(approve.hasAttribute('disabled')).toBe(true);

      isCatUnread = false;
      isOldCoinSpent = true;
      fireEvent.click(tryAgain);
      await waitFor(() => expect(approve.hasAttribute('disabled')).toBe(false), SETTLED);
      fireEvent.click(approve);
      await waitFor(() => expect(usedCoin()).toBe(NEW), SETTLED);
    },
    30_000
  );

  it('Approve waits until the cat is read again, also with an earlier answer at hand', async () => {
    await listedThenMoved();
    const read = Promise.withResolvers<void>();
    catAnswer = read.promise;
    // Nothing else holds the old coin back.
    isOldCoinSpent = false;
    const approve = await openDialog({ catId: CAT_ID });
    await act(() => new Promise(resolve => setTimeout(resolve, 1_500)));
    expect(approve.hasAttribute('disabled')).toBe(true);
    expect(screen.queryByTestId('cat21-cost-line')).toBeNull();

    isOldCoinSpent = true;
    await act(async () => {
      read.resolve();
      await read.promise;
    });
    await waitFor(() => expect(approve.hasAttribute('disabled')).toBe(false), SETTLED);
    fireEvent.click(approve);
    await waitFor(() => expect(signedCoin()).toBe(NEW), SETTLED);
  }, 30_000);

  it('an agent without a click waits for that read too', async () => {
    await listedThenMoved();
    const read = Promise.withResolvers<void>();
    catAnswer = read.promise;
    await openDialog({ mode: 'autonomous', transport: 'mcp-nmh', catId: CAT_ID });
    await everythingButTheLedgerIn();
    await act(() => new Promise(resolve => setTimeout(resolve, 1_500)));
    expect(answers()).toEqual([]);
    await act(async () => {
      read.resolve();
      await read.promise;
    });
    await waitFor(() => expect(signedCoin()).toBe(NEW), SETTLED);
    expect(answers()).toEqual([]);
  }, 30_000);
});

describe('a cat’s coin of which only a part could be read, by hand', () => {
  const SETTLED = { timeout: 8_000 };
  const CLEAN = { txid: 'ab'.repeat(32), vout: 0, value: 100_000, address: PAYMENT };
  /** A larger coin with nothing on it. */
  const OTHER_COIN = { ...CLEAN, txid: '99'.repeat(32), value: 200_000 };
  const SECOND_CAT = 'dd'.repeat(32);
  const INSCRIPTION = `${'ee'.repeat(32)}i0`;
  /** On the coin that pays a mint. */
  const PAYING_INSCRIPTION = `${'fa'.repeat(32)}i0`;
  /** The two as a sentence writes them. */
  const INSCRIPTION_IN_SHORT = 'Inscription eeeeeeee…eeeeeei0';
  const PAYING_INSCRIPTION_IN_SHORT = 'Inscription fafafafa…fafafai0';
  const RUNE = 'Rune UNCOMMON•GOODS 2500\u00a0¤';
  /** Block 814800's first sat: an uncommon one. */
  const FIRST_OF_BLOCK = 1_953_000_000_000_000;
  /** The bid sends 546 sats of the coin to the buyer: all of this one, a part of the larger. */
  const SMALL = 546;
  const LARGE = 10_000;

  type Index = 'answers' | 'busy' | 'behind';
  /** A coin, and how each source answers for it at the moment. */
  interface ReadCoin {
    sats: number;
    ord: Index;
    cat21Ord: Index;
    /** The bitcoin API, which says whether the coin is spent. */
    electrs: 'answers' | 'busy';
    /** The cats on it; of the cat's coin, those beside the one of the request. */
    otherCats: string[];
    inscriptions: string[];
    runes: string[];
    satRanges: [number, number][] | null;
    /** The assets whose own record gets no answer. */
    withoutRecord: string[];
  }
  let coin: ReadCoin;
  /** The coin that pays. */
  let paying: ReadCoin;

  /** The sats of a coin with the first ones of `count` blocks, behind common ones. */
  function uncommon(count: number, sats: number): [number, number][] {
    return [
      [FIRST_OF_BLOCK + 1_000, FIRST_OF_BLOCK + 1_000 + sats - count],
      ...Array.from({ length: count }, (_, i): [number, number] => {
        const sat = (i + 2) * 5_000_000_000;
        return [sat, sat + 1];
      }),
    ];
  }

  function answerAs(how: Index, body: object) {
    if (how === 'busy') return new Response('busy', { status: 503 });
    return Response.json({ spent: false, ...body, indexed: how === 'answers' });
  }

  const READ: ReadCoin = {
    sats: SMALL,
    ord: 'answers',
    cat21Ord: 'answers',
    electrs: 'answers',
    otherCats: [],
    inscriptions: [],
    runes: [],
    satRanges: null,
    withoutRecord: [],
  };

  beforeEach(() => {
    coin = READ;
    paying = { ...READ, sats: CLEAN.value };
    policy({ dailyCapSats: 1_000_000, maxSpendPerActionSats: 1_000_000 });
    mocks.fetchCat21 = key =>
      Promise.resolve({
        id: key,
        number: 21,
        satpoint: `${CAT_ID}:0:0`,
        address: ORDINALS,
        value: coin.sats,
      });
    function answersOn(on: ReadCoin, address: string, cats: string[]) {
      // An index that is behind does not know the coin, so it lists nothing on it.
      const { ord, cat21Ord } = answersFor(
        on.sats,
        address,
        on.ord === 'behind' ? [] : on.inscriptions,
        on.cat21Ord === 'behind' ? [] : cats.map(cat => `${cat}i0`),
        on.ord === 'behind' ? [] : on.runes
      );
      const sats = on.satRanges ? { sat_ranges: on.satRanges } : {};
      return [
        answerAs(on.ord, { ...ord, ...sats }),
        answerAs(on.cat21Ord, { ...cat21Ord, ...sats }),
      ];
    }
    function spending({ electrs }: ReadCoin) {
      return electrs === 'busy'
        ? new Response('busy', { status: 503 })
        : Response.json({ spent: false });
    }
    vi.stubGlobal('fetch', (input: string) => {
      const [ordOnCat, cat21OrdOnCat] = answersOn(coin, ORDINALS, [CAT_ID, ...coin.otherCats]);
      const [ordOnPaying, cat21OrdOnPaying] = answersOn(paying, PAYMENT, paying.otherCats);
      const [ordOnOther, cat21OrdOnOther] = answersOn(
        { ...READ, sats: OTHER_COIN.value },
        PAYMENT,
        []
      );
      const answers = new Map([
        [`${ordBase}/output/${CAT_ID}:0`, ordOnCat],
        [`${cat21OrdBase}/output/${CAT_ID}:0`, cat21OrdOnCat],
        [`${ordBase}/output/${CLEAN.txid}:0`, ordOnPaying],
        [`${cat21OrdBase}/output/${CLEAN.txid}:0`, cat21OrdOnPaying],
        [`${ordBase}/output/${OTHER_COIN.txid}:0`, ordOnOther],
        [`${cat21OrdBase}/output/${OTHER_COIN.txid}:0`, cat21OrdOnOther],
      ]);
      const { pathname } = new URL(input);
      const paths = new Map([
        [`/api/tx/${CAT_ID}/outspend/0`, spending(coin)],
        [`/api/tx/${CLEAN.txid}/outspend/0`, spending(paying)],
      ]);
      const records = new Map([
        [`${CAT_ID}i0`, { number: 21, satpoint: `${CAT_ID}:0:0` }],
        [`${SECOND_CAT}i0`, { number: 30, satpoint: `${CAT_ID}:0:200` }],
        [INSCRIPTION, { number: 7, satpoint: `${CAT_ID}:0:100` }],
        [PAYING_INSCRIPTION, { number: 8, satpoint: `${CLEAN.txid}:0:0` }],
      ]);
      const id = pathname.replace('/inscription/', '');
      const record = records.get(id);
      if (record && [coin, paying].some(({ withoutRecord }) => withoutRecord.includes(id)))
        return Promise.resolve(new Response('busy', { status: 503 }));
      return Promise.resolve(
        answers.get(input) ??
          paths.get(pathname) ??
          (record ? Response.json({ id, ...record }) : new Response('not found', { status: 404 }))
      );
    });
  });

  function approve() {
    return screen.getByTestId('cat21-confirmation-approve');
  }
  function isHeld() {
    return approve().hasAttribute('disabled');
  }
  function statements() {
    return screen
      .queryAllByTestId('cat21-asset-consent-statement')
      .map(({ textContent }) => textContent);
  }
  /** The rows above the tick: every inscription the statements shorten, with its whole id and its page. */
  function inFull() {
    return screen
      .queryAllByTestId('cat21-asset-consent-count-row')
      .map(({ textContent, title, tagName }) => ({ textContent, title, tagName }));
  }
  function rowInFull(id: string) {
    return { textContent: `Inscription ${id}`, title: id, tagName: 'BUTTON' };
  }
  function onTheCoin() {
    return screen.queryAllByTestId('cat21-cat-unit-item').map(({ textContent }) => textContent);
  }
  /** The window for the request, with the limits read. */
  async function open(request: Partial<RouteMocks['request']>, coins = [CLEAN]) {
    mocks.request = { mode: 'manual', transport: 'popup', ...request };
    mocks.coins = coins;
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
  }

  /** One box, empty, for this one statement; Approve is held, and a press on it does nothing. */
  async function expectEmptyBox(statement: string) {
    await waitFor(() => expect(statements()).toEqual([keepNumbersOnOneLine(statement)]), SETTLED);
    await everythingButTheLedgerIn();
    const [box, ...others] = screen.getAllByTestId('cat21-asset-consent-checkbox');
    expect(others).toEqual([]);
    expect(box).toHaveProperty('checked', false);
    expect(isHeld()).toBe(true);
    fireEvent.click(approve());
    await everythingButTheLedgerIn();
    expectNothingDone();
    return box;
  }
  /** Nothing is booked, signed or sent. */
  function expectNothingDone() {
    expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' });
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  }
  async function tick(box: HTMLElement) {
    fireEvent.click(box);
    await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
  }
  /** The window's repeats, run by hand, and how often ord was asked for the cat's coin. */
  function repeats() {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onTestFinished(() => void vi.useRealTimers());
    let reads = 0;
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string) => {
      if (input === `${ordBase}/output/${CAT_ID}:0`) reads += 1;
      return answer(input);
    });
    return {
      reads: () => reads,
      async pass() {
        act(() => void vi.advanceTimersByTime(readAgainInterval));
        await everythingButTheLedgerIn();
      },
    };
  }
  /** The click books on the day's limit, then signs. */
  async function expectSignsOnClick() {
    fireEvent.click(approve());
    await waitFor(
      () => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }),
      SETTLED
    );
    expect(mocks.sign).not.toHaveBeenCalled();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(mocks.sign).toHaveBeenCalledTimes(1), SETTLED);
  }

  const PART_READ =
    'Not everything on this coin could be read, so there may be more on it than is named below. Try again in a moment, or confirm below.';
  const NOTHING_READ =
    'This coin could not be read, so we cannot say what is on it. Try again, or confirm below.';
  const NOTHING_KNOWN_YET =
    'The content of this coin is not known yet, so we cannot say what is on it. Try again once the indexes have caught up, or confirm below.';

  interface Action {
    name: string;
    request(): Partial<RouteMocks['request']>;
    sats: number;
    where: string;
    /** What the statement says of a cat that was not read: only a transfer is about the cat. */
    catUnread: string;
    /** What the statement says goes there. */
    all: string;
  }
  const transfer: Action = {
    name: 'a transfer',
    request: () => ({ catId: CAT_ID }),
    sats: LARGE,
    where: `the recipient (${RECIPIENT})`,
    catUnread: ', so the cat may not be on it,',
    all: 'all of it',
  };
  const accept: Action = {
    name: 'an accepted bid',
    request: () => ({ bid: bidToAccept({}, SMALL) }),
    sats: SMALL,
    where: `the buyer (${RECIPIENT})`,
    catUnread: ',',
    all: 'all of it',
  };
  const acceptOfAPart: Action = {
    ...accept,
    name: 'an accepted bid that brings a part of the coin back',
    request: () => ({ bid: bidToAccept({}, LARGE) }),
    sats: LARGE,
    all: 'whatever of it leaves',
  };
  const actions = [transfer, accept, acceptOfAPart];

  /** What the tick says when `read` was read on the coin beside the cat. */
  function partRead(read: string, { where, catUnread, all }: Action, isCatRead: boolean) {
    return `I know that this coin carries ${read}, that the rest of its contents could not be checked${isCatRead ? ',' : catUnread} and that ${all} goes to ${where}.`;
  }
  function nothingRead({ where, catUnread }: Action, isCatRead: boolean) {
    return `I know that the contents of this coin could not be checked${isCatRead ? ',' : catUnread} and whatever is on it goes to ${where}.`;
  }

  interface PartRead {
    how: string;
    coin: Partial<ReadCoin>;
    /** The line above the tick. */
    line: string;
    tick(action: Action): string;
    /** The list under "On this coin:". */
    items: string[];
    /** The inscriptions the tick names in short. */
    shortened?: string[];
  }
  const partReads: PartRead[] = [
    {
      how: 'ord does not answer, the cat is read',
      coin: { ord: 'busy' },
      line: PART_READ,
      tick: action => nothingRead(action, true),
      items: ['Cat #21'],
    },
    {
      how: 'ord is behind, the cat is read',
      coin: { ord: 'behind' },
      line: PART_READ,
      tick: action => nothingRead(action, true),
      items: ['Cat #21'],
    },
    {
      how: 'ord does not answer, a second cat is read',
      coin: { ord: 'busy', otherCats: [SECOND_CAT] },
      line: PART_READ,
      tick: action => partRead('Cat #30', action, true),
      items: ['Cat #21', 'Cat #30'],
    },
    {
      how: 'the cat index does not answer, a rune is read',
      coin: { cat21Ord: 'busy', runes: ['UNCOMMON•GOODS'] },
      line: PART_READ,
      tick: action => partRead(RUNE, action, false),
      items: [RUNE],
    },
    {
      how: 'the cat index is behind, a rune is read',
      coin: { cat21Ord: 'behind', runes: ['UNCOMMON•GOODS'] },
      line: PART_READ,
      tick: action => partRead(RUNE, action, false),
      items: [RUNE],
    },
    {
      how: 'the cat index does not answer, a rune and an inscription are read',
      coin: { cat21Ord: 'busy', runes: ['UNCOMMON•GOODS'], inscriptions: [INSCRIPTION] },
      line: PART_READ,
      tick: action => partRead(`${RUNE} and ${INSCRIPTION_IN_SHORT}`, action, false),
      items: [`inscription ${INSCRIPTION}`, RUNE],
      shortened: [INSCRIPTION],
    },
    {
      how: 'the cat index does not answer, ord finds nothing',
      coin: { cat21Ord: 'busy' },
      line: NOTHING_READ,
      tick: action => nothingRead(action, false),
      items: [],
    },
    {
      how: 'neither index answers',
      coin: { ord: 'busy', cat21Ord: 'busy' },
      line: NOTHING_READ,
      tick: action => nothingRead(action, false),
      items: [],
    },
    {
      how: 'both indexes are behind',
      coin: { ord: 'behind', cat21Ord: 'behind' },
      line: NOTHING_KNOWN_YET,
      tick: action => nothingRead(action, false),
      items: [],
    },
    {
      how: 'the record of an inscription gets no answer, so it has no place',
      coin: { inscriptions: [INSCRIPTION], withoutRecord: [INSCRIPTION] },
      line: PART_READ,
      tick: action => partRead(INSCRIPTION_IN_SHORT, action, true),
      items: ['Cat #21', `inscription ${INSCRIPTION}`],
      shortened: [INSCRIPTION],
    },
    {
      how: 'the record of the cat gets no answer, so it has neither a number nor a place',
      coin: { withoutRecord: [`${CAT_ID}i0`] },
      line: PART_READ,
      tick: action => nothingRead(action, true),
      items: ['a cat whose number is not known'],
    },
  ];
  const cases = actions.flatMap(action =>
    partReads.map(read => ({ name: action.name, action, ...read }))
  );
  it.each(cases)(
    '$name, $how: the tick names what was read, and nothing is signed before it',
    async ({ action, coin: over, line, tick: statement, items, shortened = [] }) => {
      coin = { ...coin, sats: action.sats, ...over };
      await open(action.request());
      const box = await expectEmptyBox(statement(action));
      const [message] = screen.getByTestId('cat21-cat-unit-confirm').children;
      expect(message.textContent).toBe(line);
      expect(onTheCoin()).toEqual(items);
      expect(inFull()).toEqual(shortened.map(rowInFull));
      await tick(box);
      await expectSignsOnClick();
    },
    30_000
  );

  it.each(actions)(
    '$name of a second cat whose record gets no answer: the tick says that its number is not known',
    async action => {
      coin = {
        ...coin,
        sats: action.sats,
        otherCats: [SECOND_CAT],
        withoutRecord: [`${SECOND_CAT}i0`],
      };
      await open(action.request());
      await waitFor(() => expect(statements()).toHaveLength(1), SETTLED);
      await everythingButTheLedgerIn();
      expect(statements()).toEqual([partRead('a cat whose number is not known', action, true)]);
      expect(onTheCoin()).toEqual(['Cat #21', 'a cat whose number is not known']);
      expect(isHeld()).toBe(true);
      expectNothingDone();
      await tick(screen.getByTestId('cat21-asset-consent-checkbox'));
      await expectSignsOnClick();
    },
    30_000
  );

  interface Change {
    how: string;
    before(action: Action): Partial<ReadCoin>;
    ticked(action: Action): string;
    after(action: Action): Partial<ReadCoin>;
    told(action: Action): string;
  }
  const FEW = 'the uncommon sat from block 2 and the uncommon sat from block 3';
  const changes: Change[] = [
    {
      how: 'a rune shows',
      before: () => ({ cat21Ord: 'busy' }),
      ticked: action => nothingRead(action, false),
      after: () => ({ runes: ['UNCOMMON•GOODS'] }),
      told: action => partRead(RUNE, action, false),
    },
    {
      how: 'a second rune shows',
      before: () => ({ cat21Ord: 'busy', runes: ['UNCOMMON•GOODS'] }),
      ticked: action => partRead(RUNE, action, false),
      after: () => ({ runes: ['UNCOMMON•GOODS', 'SECOND•RUNE'] }),
      told: action => partRead(`${RUNE} and Rune SECOND•RUNE 2500\u00a0¤`, action, false),
    },
    {
      how: 'a second cat shows',
      before: () => ({ ord: 'busy' }),
      ticked: action => nothingRead(action, true),
      after: () => ({ otherCats: [SECOND_CAT] }),
      told: action => partRead('Cat #30', action, true),
    },
    {
      how: 'the cat is not read again',
      before: () => ({ ord: 'busy' }),
      ticked: action => nothingRead(action, true),
      after: () => ({ cat21Ord: 'busy' }),
      told: action => nothingRead(action, false),
    },
    {
      how: 'two rare sats are more than listed',
      before: ({ sats }) => ({ cat21Ord: 'busy', satRanges: uncommon(2, sats) }),
      ticked: action => partRead(FEW, action, false),
      after: ({ sats }) => ({ satRanges: uncommon(1_100, sats) }),
      told: action => partRead('more than 1 000 rare sats', action, false),
    },
  ];
  // 1,100 rare sats do not fit on a coin of 546, so the bid for all of it has a larger one.
  const changed = changes.flatMap(change =>
    [transfer, acceptOfAPart].map(action => ({ name: action.name, action, ...change }))
  );
  it.each(changed)(
    '$name ticked for a coin read in part, then $how: the box is empty, nothing booked, signed or sent',
    async ({ action, before, ticked, after, told }) => {
      coin = { ...coin, sats: action.sats, ...before(action) };
      await open(action.request());
      await tick(await expectEmptyBox(ticked(action)));
      coin = { ...coin, ...after(action) };
      fireEvent.click(approve());
      expect(
        await screen.findByText(
          /^What goes along with this transaction changed after you confirmed it\./u,
          undefined,
          SETTLED
        )
      ).toBeDefined();
      const box = await expectEmptyBox(told(action));
      // A tick for the new request is all that is missing.
      await tick(box);
      await expectSignsOnClick();
    },
    30_000
  );

  it.each([accept, acceptOfAPart])(
    '$name that names an inscription that was read: the list shows it, the tick is for the rest',
    async action => {
      coin = { ...coin, sats: action.sats, cat21Ord: 'busy', inscriptions: [INSCRIPTION] };
      const bid = bidToAccept({ expectedInscriptionIds: [INSCRIPTION] }, action.sats);
      await open({ bid });
      const box = await expectEmptyBox(nothingRead(action, false));
      expect(onTheCoin()).toEqual([`inscription ${INSCRIPTION}`]);
      await tick(box);
      await expectSignsOnClick();
    },
    30_000
  );

  const silentElectrs = [
    { on: 'only the cat', runes: [], items: ['Cat #21'], tick: nothingRead },
    {
      on: 'a rune beside the cat',
      runes: ['UNCOMMON•GOODS'],
      items: ['Cat #21', RUNE],
      tick: (action: Action, isCatRead: boolean) => partRead(RUNE, action, isCatRead),
    },
  ].flatMap(read => actions.map(action => ({ name: action.name, action, ...read })));
  it.each(silentElectrs)(
    '$name, $on, both indexes answer and the bitcoin API is silent: nothing is signed before the tick',
    async ({ action, runes, items, tick: statement }) => {
      coin = { ...coin, sats: action.sats, electrs: 'busy', runes };
      await open(action.request());
      const box = await expectEmptyBox(statement(action, true));
      expect(onTheCoin()).toEqual(items);
      await tick(box);
      await expectSignsOnClick();
    },
    30_000
  );

  function lineAboveTheTick() {
    const [message] = screen.getByTestId('cat21-cat-unit-confirm').children;
    return message.textContent;
  }
  it.each(silentElectrs)(
    '$name, $on, the bitcoin API is silent: the line above the tick does not deny what the list names',
    async ({ action, runes, tick: statement }) => {
      coin = { ...coin, sats: action.sats, electrs: 'busy', runes };
      await open(action.request());
      await expectEmptyBox(statement(action, true));
      expect(lineAboveTheTick()).toBe(PART_READ);
    },
    30_000
  );
  it.each([accept, acceptOfAPart])(
    '$name that names an inscription that was read: the line above the tick does not deny it',
    async action => {
      coin = { ...coin, sats: action.sats, cat21Ord: 'busy', inscriptions: [INSCRIPTION] };
      await open({ bid: bidToAccept({ expectedInscriptionIds: [INSCRIPTION] }, action.sats) });
      await expectEmptyBox(nothingRead(action, false));
      expect(lineAboveTheTick()).toBe(PART_READ);
    },
    30_000
  );

  describe('a bid that says itself where the runes go', () => {
    /** An empty runestone, which overrides where runes go without one. */
    const RUNESTONE = '6a5d0100';
    function bid() {
      return { bid: bidToAccept({}, SMALL, RUNESTONE) };
    }

    it.each<[string, Partial<ReadCoin>, string]>([
      [
        'does not answer',
        { ord: 'busy' },
        'This coin could not be read (the index answered 503), so it cannot be moved safely. Try again.',
      ],
      [
        'is behind',
        { ord: 'behind' },
        'The content of this coin is not known yet, so it cannot be moved safely. Try again once the indexes have caught up.',
      ],
      [
        'finds nothing and the cat index does not answer',
        { cat21Ord: 'busy' },
        'This coin could not be read (the index answered 503), so it cannot be moved safely. Try again.',
      ],
    ])(
      'ord %s: no box, nothing signed, until both indexes answer',
      async (_how, on, sentence) => {
        coin = { ...coin, ...on };
        await open(bid());
        expect(await screen.findByText(sentence, undefined, SETTLED)).toBeDefined();
        await everythingButTheLedgerIn();
        expect(screen.queryAllByTestId('cat21-asset-consent-checkbox')).toEqual([]);
        expect(isHeld()).toBe(true);
        fireEvent.click(approve());
        await everythingButTheLedgerIn();
        expectNothingDone();
        coin = READ;
        fireEvent.click(screen.getByTestId('cat21-cat-unit-try-again'));
        await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
        await expectSignsOnClick();
      },
      30_000
    );

    it('ord answers after a while: Approve opens by itself, and the coin is not read again', async () => {
      const window = repeats();
      coin = { ...coin, ord: 'busy' };
      await open(bid());
      await screen.findByTestId('cat21-cat-unit-try-again', undefined, SETTLED);
      await window.pass();
      expect(isHeld()).toBe(true);
      coin = READ;
      await window.pass();
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      expect(screen.queryAllByTestId('cat21-asset-consent-checkbox')).toEqual([]);
      const asked = window.reads();
      await window.pass();
      expect(window.reads()).toBe(asked);
      expectNothingDone();
      vi.useRealTimers();
      await expectSignsOnClick();
    }, 30_000);

    it('ord answers with a rune: Approve stays held, and the coin is not read again', async () => {
      const window = repeats();
      coin = { ...coin, ord: 'busy' };
      await open(bid());
      await screen.findByTestId('cat21-cat-unit-try-again', undefined, SETTLED);
      coin = { ...READ, runes: ['UNCOMMON•GOODS'] };
      await window.pass();
      await waitFor(() => expect(onTheCoin()).toEqual(['Cat #21', RUNE]), SETTLED);
      const asked = window.reads();
      await window.pass();
      await window.pass();
      expect(window.reads()).toBe(asked);
      expect(screen.queryAllByTestId('cat21-asset-consent-checkbox')).toEqual([]);
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expectNothingDone();
    }, 30_000);

    it('ord answers with rare sats: the box names them and is empty, and the tick opens Approve', async () => {
      const window = repeats();
      coin = { ...coin, ord: 'busy' };
      await open(bid());
      await screen.findByTestId('cat21-cat-unit-try-again', undefined, SETTLED);
      coin = { ...READ, satRanges: uncommon(2, SMALL) };
      await window.pass();
      const box = await screen.findByTestId('cat21-asset-consent-checkbox', undefined, SETTLED);
      expect(box).toHaveProperty('checked', false);
      expect(statements()).toEqual(
        [2, 3].map(block =>
          keepNumbersOnOneLine(
            `I know that the uncommon sat from block ${block} goes to ${accept.where}.`
          )
        )
      );
      expect(isHeld()).toBe(true);
      expectNothingDone();
      await tick(box);
      vi.useRealTimers();
      await expectSignsOnClick();
    }, 30_000);

    it('ord read an inscription and no runes, the cat index does not answer: the box as without a runestone', async () => {
      coin = { ...coin, cat21Ord: 'busy', inscriptions: [INSCRIPTION] };
      await open(bid());
      await tick(await expectEmptyBox(partRead(INSCRIPTION_IN_SHORT, accept, false)));
      expect(inFull()).toEqual([rowInFull(INSCRIPTION)]);
      await expectSignsOnClick();
    }, 30_000);
  });

  it.each(actions)(
    '$name while ord does not answer: beside a box the coin is not read again, and the tick stays',
    async action => {
      const window = repeats();
      coin = { ...coin, sats: action.sats, ord: 'busy' };
      await open(action.request());
      const box = await expectEmptyBox(nothingRead(action, true));
      const asked = window.reads();
      expect(asked).toBeGreaterThan(0);
      await window.pass();
      expect(window.reads()).toBe(asked);
      await tick(box);
      await window.pass();
      await window.pass();
      expect(window.reads()).toBe(asked);
      expect(box).toHaveProperty('checked', true);
      expect(isHeld()).toBe(false);
      vi.useRealTimers();
      await expectSignsOnClick();
    },
    30_000
  );

  // Nothing on the coin leaves the account, so there is nothing to confirm.
  it.each<[string, Partial<ReadCoin>]>([
    ['ord does not answer', { ord: 'busy' }],
    ['ord is behind', { ord: 'behind' }],
    ['the cat index does not answer', { cat21Ord: 'busy' }],
    ['the bitcoin API does not answer', { electrs: 'busy' }],
    ['neither index answers', { ord: 'busy', cat21Ord: 'busy' }],
  ])(
    'a transfer to the own ordinals address, %s: no box, and the click signs',
    async (_how, on) => {
      coin = { ...coin, sats: LARGE, ...on };
      await open({
        path: RouteUrls.Cat21TransferConfirm,
        bid: { mode: 'manual', catId: CAT_ID, recipient: ORDINALS, feeRate: 2 },
      });
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      expect(screen.queryAllByTestId('cat21-asset-consent-checkbox')).toEqual([]);
      expectNothingDone();
      await expectSignsOnClick();
    },
    30_000
  );

  describe('a mint paid by a coin read in part', () => {
    /** Picks the coin in the list, which stands open while no coin is recommended. */
    async function pick(txid: string) {
      const rows = await screen.findAllByTestId('cat21-funding-picker-row', undefined, SETTLED);
      const row = rows.find(({ textContent }) => textContent?.includes(txid.slice(0, 8)));
      if (!row) throw new Error('the coin is not in the list');
      fireEvent.click(within(row).getByTestId('cat21-funding-picker-pick'));
    }
    async function openTheList() {
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      fireEvent.click(screen.getByRole('button', { name: /details/iu }));
      fireEvent.click(await screen.findByTestId('cat21-cost-change-coin'));
    }
    const UNREAD_REST = `I know that the contents of this coin could not be checked, and whatever is on it goes to the recipient (${RECIPIENT}) and the miner as fee, where it is lost.`;
    const NAMED_INSCRIPTION = `I know that this coin carries ${PAYING_INSCRIPTION_IN_SHORT}, but not on which of its sats, so the new cat may go onto it, and it goes to the recipient (${RECIPIENT}) and the miner as fee, where it is lost.`;
    const RUNE_LEAVES = `I know that ${RUNE} goes to the recipient (${RECIPIENT}).`;
    const RARE_LEAVES = [2, 3].map(
      block =>
        `I know that the uncommon sat from block ${block} goes to the miner as fee and is lost.`
    );

    /** One box, empty, for these statements; Approve is held, and a press on it does nothing. */
    async function expectOneEmptyBox(told: string[]) {
      await waitFor(() => expect(statements()).toEqual(told.map(keepNumbersOnOneLine)), SETTLED);
      await everythingButTheLedgerIn();
      const isShortened = told.includes(NAMED_INSCRIPTION);
      expect(inFull()).toEqual(isShortened ? [rowInFull(PAYING_INSCRIPTION)] : []);
      const [box, ...others] = screen.getAllByTestId('cat21-asset-consent-checkbox');
      expect(others).toEqual([]);
      expect(box).toHaveProperty('checked', false);
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expectNothingDone();
      return box;
    }

    const named: { how: string; on: Partial<ReadCoin>; told: string[] }[] = [
      { how: 'nothing', on: { ord: 'busy' }, told: [UNREAD_REST] },
      {
        how: 'an inscription',
        on: { cat21Ord: 'busy', inscriptions: [PAYING_INSCRIPTION] },
        told: [NAMED_INSCRIPTION, UNREAD_REST],
      },
      {
        how: 'a rune',
        on: { cat21Ord: 'busy', runes: ['UNCOMMON•GOODS'] },
        told: [RUNE_LEAVES, UNREAD_REST],
      },
      {
        how: 'two rare sats',
        on: { cat21Ord: 'busy', satRanges: uncommon(2, CLEAN.value) },
        told: [...RARE_LEAVES, UNREAD_REST],
      },
    ];
    it.each(named)(
      '$how was read: the tick names it, and nothing is signed before it',
      async ({ on, told }) => {
        paying = { ...paying, ...on };
        await open({});
        await pick(CLEAN.txid);
        await tick(await expectOneEmptyBox(told));
        await expectSignsOnClick();
      },
      30_000
    );

    it.each(named.slice(1))(
      '$how shows after the tick: the box is empty, nothing booked, signed or sent',
      async ({ on, told }) => {
        paying = { ...paying, cat21Ord: 'busy' };
        await open({});
        await pick(CLEAN.txid);
        await tick(await expectOneEmptyBox([UNREAD_REST]));
        paying = { ...paying, ...on };
        fireEvent.click(approve());
        await tick(await expectOneEmptyBox(told));
        await expectSignsOnClick();
      },
      30_000
    );

    it('all was read but where the inscription sits: the tick names it and claims nothing more', async () => {
      paying = {
        ...paying,
        inscriptions: [PAYING_INSCRIPTION],
        withoutRecord: [PAYING_INSCRIPTION],
      };
      await open({});
      await tick(await expectOneEmptyBox([NAMED_INSCRIPTION]));
      await expectSignsOnClick();
    }, 30_000);

    it.each<[string, Partial<ReadCoin>, string]>([
      [
        'an inscription without a known place',
        { inscriptions: [PAYING_INSCRIPTION], withoutRecord: [PAYING_INSCRIPTION] },
        NAMED_INSCRIPTION,
      ],
      ['a rune', { runes: ['UNCOMMON•GOODS'] }, RUNE_LEAVES],
    ])(
      'the silent index answers at the click with %s: nothing is signed, and the new empty box names it',
      async (_what, on, told) => {
        paying = { ...paying, cat21Ord: 'busy' };
        await open({});
        await pick(CLEAN.txid);
        await tick(await expectOneEmptyBox([UNREAD_REST]));
        paying = { ...paying, cat21Ord: 'answers', ...on };
        fireEvent.click(approve());
        await tick(await expectOneEmptyBox([told]));
        await expectSignsOnClick();
      },
      30_000
    );

    it('the ticked coin is gone at the click: nothing is signed, no tick is left, and another coin pays', async () => {
      paying = { ...paying, cat21Ord: 'busy' };
      await open({}, [CLEAN, OTHER_COIN]);
      await openTheList();
      await pick(CLEAN.txid);
      await tick(await expectOneEmptyBox([UNREAD_REST]));
      mocks.coins = [OTHER_COIN];
      fireEvent.click(approve());
      await waitFor(
        () => expect(screen.queryAllByTestId('cat21-asset-consent-checkbox')).toEqual([]),
        SETTLED
      );
      await everythingButTheLedgerIn();
      expectNothingDone();
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      await expectSignsOnClick();
    }, 30_000);

    it('more rare sats than listed: no box, nothing is signed, and another coin pays', async () => {
      paying = { ...paying, cat21Ord: 'busy', satRanges: uncommon(1_100, CLEAN.value) };
      await open({}, [CLEAN, OTHER_COIN]);
      await openTheList();
      await pick(CLEAN.txid);
      expect(
        (await screen.findByTestId('cat21-funding-notice-unavailable', undefined, SETTLED))
          .textContent
      ).toContain('This coin could not be read, so it cannot be moved safely. Try again.');
      await everythingButTheLedgerIn();
      expect(screen.queryAllByTestId('cat21-asset-consent-checkbox')).toEqual([]);
      expect(isHeld()).toBe(true);
      fireEvent.click(approve());
      await everythingButTheLedgerIn();
      expectNothingDone();
      await pick(OTHER_COIN.txid);
      await waitFor(() => expect(isHeld()).toBe(false), SETTLED);
      await expectSignsOnClick();
    }, 30_000);
  });
});
