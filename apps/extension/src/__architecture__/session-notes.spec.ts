// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   every module that writes to chrome.storage.session, and what it stores there
 * Faked:  chrome.storage, the lock manager, the windows and tabs, the network, and what the send
 *         form reads of the store
 * Proves: no note the wallet keeps in memory has an entry or a field that is not listed here,
 *         and so none that PRIVACY-POLICY.md ("What stays on your computer") was not held against
 */
import { act, renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';

import '@tests/unit/jsdom-bytes';

import { spendersNotAsked } from '@tests/unit/spenders-not-asked';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import type { SendOrder } from '@shared/cat21/send-order';
import { spendOf } from '@shared/cat21/spent-outpoints';
import {
  keepAnswerOnClose,
  keepRequest,
  keepWindowOfRequest,
  takeAnswer,
  takeApproval,
} from '@shared/messaging/answer-on-window-close';
import { noAgentLimits } from '@shared/storage/agent-limits-keys';
import { openStoredWallet } from '@shared/storage/wallet-of-window';

import { useUpdatePersistedSendFormValues } from '@app/features/popup-send-form-restoration/use-update-persisted-send-form-values';
import { initalizeWalletSession } from '@app/store/session-restore';
import { createAgentLimits } from '@background/cat21/agent-limits';
import { createOneAtATime } from '@background/cat21/one-at-a-time';
import type { CoinSpend, Whereabouts } from '@background/cat21/outspend-read';
import { createOwnSends } from '@background/cat21/own-sends';
import {
  claimCat21Outgoing,
  endUnsentCat21Request,
  stashCat21Request,
} from '@background/cat21/popup-bridge';
import { createSendTransaction } from '@background/cat21/send-transaction';
import { createSentTransactions } from '@background/cat21/sent-transactions';
import { RELEASE_MS, SECOND_LOOK_MS, createSpentCoins } from '@background/cat21/spent-coins';
import { keepUndelivered } from '@background/messaging/undelivered-answers';

vi.mock('@app/store', () => ({ useHasStateRehydrated: () => true }));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'aabbccdd', accountIndex: 0 }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ id: 'mainnet' }),
}));
vi.mock('@app/common/utils', () => ({ isPopupMode: () => true }));
vi.mock('@shared/utils/get-active-tab', () => ({
  getActiveTab: () => Promise.resolve({ id: 7 }),
}));

const NOT_LISTED =
  'A note in chrome.storage.session has a new entry or field. Check that PRIVACY-POLICY.md ("What stays on your computer") is still true with it; a change there needs the maintainer\'s yes. Then name it here.';

/** What a site or an agent wrote: its fields are not the wallet's. */
const OF_OTHERS = ['intent', 'response', 'ifUnreadable', 'found', 'unknown'];

let browser: ReturnType<typeof browserStorage>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The names of all fields of a value; the coins and requests that serve as names are one each. */
function fieldsOf(value: unknown, path: string): string[] {
  if (Array.isArray(value)) return value.flatMap(item => fieldsOf(item, `${path}[]`));
  if (!isRecord(value)) return path === '' ? [] : [path];
  return Object.entries(value).flatMap(([name, field]) => {
    const at = `${path}${path === '' ? '' : '.'}${name.replace(/^[0-9a-f]{64}:\d+$/u, '<coin>')}`;
    return OF_OTHERS.includes(name) ? [at] : fieldsOf(field, at);
  });
}

/** Every entry that was ever written, with every field it ever had. */
function written() {
  const notes = new Map<string, Set<string>>();
  for (const [name, value] of browser.session.writes.flatMap(items => Object.entries(items))) {
    const entry = name.replace(/(a-request|7)$/u, '<id>');
    const fields = notes.get(entry) ?? new Set();
    fieldsOf(value, '').forEach(field => fields.add(field));
    notes.set(entry, fields);
  }
  return Object.fromEntries([...notes].map(([name, fields]) => [name, [...fields].sort()]));
}

beforeEach(async () => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  browser = browserStorage({ local: { 'persist:root': storedRoot(), ...noAgentLimits() } });
  vi.stubGlobal('chrome', {
    storage: browser.chromeStorage,
    windows: { getCurrent: () => Promise.resolve({ id: 1 }) },
  });
  await openStoredWallet();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ALICE = `0014${'a1'.repeat(20)}`;
/** Spends output 0 of `parent`, with a filler for the signature, and pays 1,000 sats to Alice. */
function rawTx(parent: string, lockTime = '00') {
  return `0200000001${parent.repeat(32)}000000000151ffffffff01e80300000000000016${ALICE}${lockTime}000000`;
}

it('the notes about transactions', async () => {
  const { session: area } = browser.chromeStorage;
  const shared = { area, inTurn: createOneAtATime(), now: () => Date.now() };
  const readSpend = vi.fn(() => Promise.resolve<CoinSpend>('unspent'));
  const coins = createSpentCoins({ ...shared, readSpend, ...spendersNotAsked });
  const readWhereabouts = vi.fn(() =>
    Promise.resolve<Whereabouts>({ is: 'unknown', isReplacedKnown: false })
  );
  const ownSends = createOwnSends({
    ...shared,
    coins,
    readWhereabouts,
    readTransaction: () =>
      Promise.resolve({ lockTime: 0, outpoints: [], inputScripts: [], payouts: [] }),
    readUnlockId: () => Promise.resolve('an unlock'),
  });
  function networkOf() {
    return Promise.resolve(defaultNetworksKeyedById.mainnet);
  }
  const sent = createSentTransactions({
    ...shared,
    readWalletId: () => Promise.resolve('a wallet'),
    readRoot: () => Promise.resolve(storedRoot()),
    networkOf,
  });
  const post = vi.fn((_url: string, raw: string) =>
    Promise.resolve(new Response(spendOf(raw).txid))
  );
  const send = createSendTransaction({
    coins,
    ownSends,
    networkOf,
    conditions: [],
    post,
    keepSent: (attempt, raw) => sent.keep(attempt, raw),
  });
  function order(raw: string, changes: Partial<SendOrder> = {}): SendOrder {
    return {
      rawTx: raw,
      accountId: 'aabbccdd:0',
      isAccountNamedByRequest: false,
      unlockId: 'an unlock',
      walletId: 'a wallet',
      networkId: NetworkIds.mainnet,
      isNetworkNamedBySite: false,
      replacedTxid: null,
      ...changes,
    };
  }
  const owner = { accountId: 'aabbccdd:0', network: NetworkIds.mainnet };

  // One whose outcome nobody knows, and one the person sends there knowing of it.
  post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await expect(send(order(rawTx('11')))).rejects.toThrow();
  await send(order(rawTx('22'), { knownTries: [spendOf(rawTx('11')).txid] }));
  // One more whose outcome nobody knows, and another one in its place the server turned down.
  const { txid: knownTry } = spendOf(rawTx('11'));
  post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await expect(send(order(rawTx('33'), { knownTries: [knownTry] }))).rejects.toThrow();
  post.mockResolvedValueOnce(new Response('dust', { status: 400 }));
  const replacedTxid = spendOf(rawTx('33')).txid;
  await expect(send(order(rawTx('33', '01'), { replacedTxid }))).rejects.toThrow();
  // The coins of the first one come free, and then a block has another one with them.
  vi.advanceTimersByTime(RELEASE_MS);
  await ownSends.linesOf(owner);
  vi.advanceTimersByTime(SECOND_LOOK_MS);
  await ownSends.linesOf(owner);
  readWhereabouts.mockResolvedValue({ is: 'overtaken', by: 'ee'.repeat(32) });
  await ownSends.linesOf(owner);

  expect(written(), NOT_LISTED).toEqual({
    'cat21:own-sends': [
      'sends[].accountId',
      'sends[].at',
      'sends[].isKnown',
      'sends[].isOffHome',
      'sends[].knownTries[]',
      'sends[].lockTime',
      'sends[].network',
      'sends[].outcome.by',
      'sends[].outcome.is',
      'sends[].outcome.isSamePayment',
      'sends[].outpoints[]',
      'sends[].payouts[].sats',
      'sends[].payouts[].script',
      'sends[].replacedTxid',
      'sends[].sentOn[].bitcoinUrl',
      'sends[].sentOn[].networkId',
      'sends[].txid',
      'walletId',
    ],
    'cat21:send-again': [
      'network',
      'order.accountId',
      'order.isAccountNamedByRequest',
      'order.isNetworkNamedBySite',
      'order.knownTries[]',
      'order.networkId',
      'order.rawTx',
      'order.replacedTxid',
      'order.unlockId',
      'order.walletId',
      'outpoints[]',
      'txid',
    ],
    'cat21:sent-transactions': ['sent[].network', 'sent[].rawTx', 'sent[].txid', 'walletId'],
    'cat21:spent-coins': [
      '<coin>.answer',
      '<coin>.answer.at',
      '<coin>.answer.since',
      '<coin>.answer.spend',
      '<coin>.freedFrom[]',
      '<coin>.network',
      '<coin>.notes[].accountId',
      '<coin>.notes[].at',
      '<coin>.notes[].id',
      '<coin>.notes[].isTurnedDown',
      '<coin>.notes[].line',
      '<coin>.notes[].outcome',
      '<coin>.notes[].txid',
      '<coin>.sentOn[].bitcoinUrl',
      '<coin>.sentOn[].networkId',
    ],
  });
});

it('the open requests and their answers', async () => {
  const { session: storage } = browser.chromeStorage;
  const intent = {
    kind: 'mint',
    recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    feeRate: 1,
  } as const;
  const agent = { intent, transport: 'mcp-nmh', storage, generateId: () => 'a-request' } as const;
  await stashCat21Request(agent);
  await claimCat21Outgoing(storage, 'a-request', 'aa'.repeat(32));
  await stashCat21Request(agent);
  await endUnsentCat21Request(storage, 'a-request');

  const frame = { documentId: 'a document', tabId: 1 };
  const response = { id: 'of the site' };
  await keepRequest('a-request', {
    frame,
    origin: 'https://site.example',
    response,
    ifUnreadable: response,
  });
  await keepWindowOfRequest('a-request', 1);
  await takeApproval('a-request', { kind: 'answer', response });
  await keepAnswerOnClose('a-request', 'sending', {
    kind: 'look-up',
    bitcoinUrl: 'https://server.example',
    txid: 'aa'.repeat(32),
    found: response,
    unknown: response,
  });
  await takeAnswer('a-request', response, { isOutcomeUnknown: true });
  await keepUndelivered('a-request', { ...frame, origin: 'https://site.example', response });

  expect(written(), NOT_LISTED).toEqual({
    'cat21-request-<id>': [
      'intent',
      'isUnsent',
      'outgoingTxid',
      'stashedAt',
      'transport',
      'walletId',
    ],
    'open-request-<id>': [
      'frame.documentId',
      'frame.tabId',
      'ifUnreadable',
      'origin',
      'response',
      'windowId',
    ],
    'request-note-<id>': [
      'answer.bitcoinUrl',
      'answer.found',
      'answer.isOutcomeUnknown',
      'answer.kind',
      'answer.response',
      'answer.txid',
      'answer.unknown',
      'stage',
      'windowId',
    ],
    'undelivered-answer-<id>': ['documentId', 'keptAt', 'origin', 'response', 'tabId'],
  });
});

it('the unlock, agent mode that is off, and the send form', async () => {
  await initalizeWalletSession('a key');
  const { local, session } = browser.chromeStorage;
  const limits = createAgentLimits({
    local,
    session,
    oneAtATime: createOneAtATime(),
    accountsWithSpend: () => Promise.resolve([]),
  });
  // The local storage takes nothing, so the session holds it.
  browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
  await limits.turnOff('aabbccdd:0').catch(() => undefined);
  browser.local.before.delete('set');

  const { result } = renderHook(() => useUpdatePersistedSendFormValues());
  await act(() => vi.advanceTimersByTimeAsync(0));
  act(() => result.current.onFormStateChange({ recipient: 'an address', amount: '1' }));
  await act(() => vi.advanceTimersByTimeAsync(0));

  expect(written(), NOT_LISTED).toEqual({
    'cat21-agent-mode-off': ['[]'],
    encryptionKey: [],
    'form-state-<id>': ['filledInFor', 'form.amount', 'form.recipient', 'walletId'],
    walletUnlockId: [],
    walletUnlocked: [],
  });
});
