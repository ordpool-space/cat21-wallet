// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { renderHook } from '@testing-library/react';
import { lockManager } from '@tests/unit/browser-storage';
import { sendingWorker } from '@tests/unit/sending-worker';
import { storedRoot } from '@tests/unit/stored-root';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { walletIdOf } from '@shared/storage/wallet-of-window';

import { assertOrderInUse } from '@background/cat21/order-in-use';
import type { CoinSpend } from '@background/cat21/outspend-read';
import { RELEASE_MS, SECOND_LOOK_MS } from '@background/cat21/spent-coins';

/**
 * @test-kind integration
 * Real:   the window's record of its signatures, the connection, the service worker's
 *         check of the order, its notes of spent coins and its way of sending
 * Faked:  chrome.storage and the event of its changes, the store's answers about the
 *         account and the network, the request to the bitcoin API
 * Proves: which signed transactions a window can still send once the wallet was locked
 */

// Every test loads the modules anew, which takes its time on a slow machine.
vi.setConfig({ testTimeout: 30_000 });

const KEY = new Uint8Array(32).fill(1);
const PAYMENT = btc.p2wpkh(pubECDSA(KEY));

function transaction(txids = ['aa'.repeat(32)]) {
  const tx = new btc.Transaction();
  for (const txid of txids) {
    const witnessUtxo = { script: PAYMENT.script, amount: 10_000n };
    tx.addInput({ txid, index: 1, witnessUtxo });
  }
  tx.addOutput({ script: PAYMENT.script, amount: 9_000n });
  return tx;
}

vi.mock('@app/store', () => ({ persistor: {}, store: {} }));
const shown = vi.hoisted(() => ({
  accountIndex: 1,
  isAccountNamed: false,
  networkId: 'mainnet',
  hasSwitched: false,
  namedBySite: '',
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'aabbccdd', accountIndex: shown.accountIndex }),
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useAppRequestedNetworkId: () => shown.namedBySite || undefined,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetworkId: () => shown.networkId,
}));
vi.mock('@app/store/ui/ui.hooks', () => ({
  useHasSwitchedAccounts: () => ({ hasSwitched: shown.hasSwitched }),
}));
vi.mock('@app/common/initial-search-params', () => ({
  initialSearchParams: { has: () => shown.isAccountNamed },
}));

/** The note about taproot coins, which waits for the person. */
const taprootNote = vi.hoisted(() => ({
  call: vi.fn<() => Promise<{ userAcceptedRisk: boolean }>>(),
}));
vi.mock('@app/features/dialogs/taproot-utxo-warning-dialog/taproot-utxo-warning-dialog', () => ({
  TaprootUtxoWarningDialog: taprootNote,
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({
    utxos: { confirmed: [], inbound: [], available: [] },
    coinState: { state: 'unknown' },
  }),
}));

type OnChanged = (changes: Record<string, unknown>, area: string) => void;

/** The one storage of the browser, which tells every window of a change unless it misses it. */
let stored: {
  /** The word its key is made of, null without a wallet. */
  wallet: string | null;
  unlockId: string | null;
  wallets: { type: string; fingerprint: string }[];
  /** The account and the network that are set. */
  account: { fingerprint: string; accountIndex: number };
  networkId: string;
};
const software = { type: 'software', fingerprint: 'aabbccdd' };
let windows: OnChanged[];
let posted: string[];
/** What the bitcoin API answers. */
let answer: Promise<Response>;
/** What the network says of a coin noted long enough ago, and how often it was asked. */
let spend: Promise<CoinSpend>;
let asked: number;
let worker: ReturnType<typeof sendingWorker>;

function setUnlockId(next: string | null, { heardBy = windows }: { heardBy?: OnChanged[] } = {}) {
  const change = { oldValue: stored.unlockId ?? undefined, newValue: next ?? undefined };
  stored.unlockId = next;
  for (const tell of heardBy) tell({ walletUnlockId: change }, 'session');
}

function rootOf(wallet: string | null) {
  return wallet === null ? undefined : storedRoot({ wallet });
}

/** Another window removes the wallet, and stores the next one when there is one. */
function setWallet(next: string | null, { heardBy = windows }: { heardBy?: OnChanged[] } = {}) {
  const change = { oldValue: rootOf(stored.wallet), newValue: rootOf(next) };
  stored.wallet = next;
  for (const tell of heardBy) tell({ 'persist:root': change }, 'local');
}

/** A page of the wallet, with modules of its own, which read the key of the session as it opens. */
async function openWindow() {
  vi.resetModules();
  const { keepUnlockId, noteSigning } = await import('@app/store/unlock-id');
  const { useSendTransaction } = await import('./use-send-transaction');
  const { useSignedFor } = await import('@app/common/made-for');
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  await openStoredWallet();
  const { useBitcoinBroadcastTransaction } = await import('./use-bitcoin-broadcast-transaction');
  keepUnlockId(stored.unlockId);
  return {
    unlockHere: keepUnlockId,
    sign(tx = transaction()) {
      noteSigning(tx.toPSBT(), renderHook(() => useSignedFor()).result.current);
      tx.sign(KEY);
      tx.finalize();
      return { rawTx: hex.encode(tx.extract()), txid: tx.id };
    },
    send: (rawTx: string, options?: { knownTries: string[] }) =>
      renderHook(() => useSendTransaction()).result.current(rawTx, options),
    broadcastTx: renderHook(() => useBitcoinBroadcastTransaction()).result.current.broadcastTx,
  };
}

beforeEach(() => {
  Object.assign(shown, {
    accountIndex: 1,
    isAccountNamed: false,
    hasSwitched: false,
    networkId: 'mainnet',
    namedBySite: '',
  });
  stored = {
    wallet: 'one',
    unlockId: 'first',
    wallets: [software],
    account: { fingerprint: 'aabbccdd', accountIndex: 1 },
    networkId: 'mainnet',
  };
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  windows = [];
  posted = [];
  asked = 0;
  spend = Promise.resolve('unspent');
  answer = Promise.resolve(new Response(signedOnce().txid));
  worker = sendingWorker(
    (_rawTx, bitcoinUrl) => {
      posted.push(bitcoinUrl);
      // Two requests get two answers, each of which is read once.
      return answer.then(response => response.clone());
    },
    order =>
      assertOrderInUse(order, {
        readUnlockId: () => Promise.resolve(stored.unlockId),
        readWalletId: () => Promise.resolve(walletIdOf(rootOf(stored.wallet))),
        readRoot: () =>
          Promise.resolve({
            wallets: { entities: Object.fromEntries(stored.wallets.entries()) },
            chains: { stx: { aabbccdd: { highestAccountIndex: 1 } } },
            keychains: { entities: { key: { descriptor: "[aabbccdd/84'/0'/1']xpub" } } },
            networks: { currentNetworkId: stored.networkId },
            active: { account: stored.account },
          }),
      }),
    () => {
      asked += 1;
      return spend;
    }
  );
  vi.stubGlobal('chrome', {
    runtime: { connect: worker.connect },
    storage: {
      onChanged: { addListener: (listener: OnChanged) => windows.push(listener) },
      local: { get: () => Promise.resolve({ 'persist:root': rootOf(stored.wallet) }) },
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function signedOnce() {
  const tx = transaction();
  tx.sign(KEY);
  tx.finalize();
  return { txid: tx.id };
}

function expectNothingLeft() {
  expect(posted).toEqual([]);
  expect([...worker.session.keys()]).toEqual([]);
}

describe('a window sends what it signed', () => {
  it('while the wallet stays unlocked on its account', async () => {
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    expect(await window.send(rawTx)).toBe(txid);
    expect(posted).toHaveLength(1);
  });

  it('whichever account is active, when the request named the account', async () => {
    shown.isAccountNamed = true;
    stored.account.accountIndex = 0;
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    expect(await window.send(rawTx)).toBe(txid);
    expect(posted).toHaveLength(1);
    expect([...worker.session.keys()].sort()).toEqual(['cat21:own-sends', 'cat21:spent-coins']);
  });

  it('not after a lock, also when it is unlocked again', async () => {
    const window = await openWindow();
    const { rawTx } = window.sign();
    setUnlockId(null);
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason: 'locked' });
    setUnlockId('second');
    window.unlockHere('second');
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason: 'locked' });
    expectNothingLeft();
  });

  it('and hears after a lock that it may have been sent when an earlier try was', async () => {
    const window = await openWindow();
    const { rawTx } = window.sign();
    answer = Promise.resolve(new Response('oops', { status: 502 }));
    await expect(window.send(rawTx)).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    setUnlockId(null);
    setUnlockId('second');
    window.unlockHere('second');
    await expect(window.send(rawTx)).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    stored.wallets = [{ ...software, fingerprint: '00000000' }];
    await expect(window.send(rawTx)).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect(posted).toHaveLength(1);
  });

  it('not when it did not hear of the lock', async () => {
    const window = await openWindow();
    const { rawTx } = window.sign();
    setUnlockId(null, { heardBy: [] });
    setUnlockId('second', { heardBy: [] });
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason: 'locked' });
    // Nor once it has the id of the present unlock for what it signs from now on.
    window.unlockHere('second');
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason: 'locked' });
    expectNothingLeft();
  });

  it('not after a lock when a Ledger signed it and the wallet has a Secret Key too', async () => {
    const ledger = { type: 'ledger', fingerprint: 'aabbccdd' };
    stored.wallets = [{ ...software, fingerprint: '11223344' }, ledger];
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    setUnlockId(null);
    setUnlockId('second');
    window.unlockHere('second');
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason: 'locked' });
    expectNothingLeft();
    // Signed again in this unlock it is sent.
    expect(await window.send(window.sign().rawTx)).toBe(txid);
  });

  it('not when it was locked while the note about taproot coins was open', async () => {
    const note = { confirm: () => undefined };
    taprootNote.call.mockImplementation(
      () =>
        new Promise(resolve => {
          Object.assign(note, { confirm: () => resolve({ userAcceptedRisk: true }) });
        })
    );
    const window = await openWindow();
    async function confirmAfter(whileOpen: () => void) {
      const onError = vi.fn();
      const { rawTx } = window.sign();
      const sending = window.broadcastTx({ tx: rawTx, delayTime: 0, onError });
      await vi.waitFor(() => expect(taprootNote.call).toHaveBeenCalled());
      whileOpen();
      note.confirm();
      const txid = await sending;
      taprootNote.call.mockClear();
      return { txid, errors: onError.mock.calls.flat() };
    }

    expect(await confirmAfter(() => setUnlockId(null))).toEqual({
      txid: undefined,
      errors: [expect.objectContaining({ reason: 'locked' })],
    });
    expectNothingLeft();
    setUnlockId('second');
    window.unlockHere('second');
    const lockedAndUnlocked = await confirmAfter(() => {
      setUnlockId(null);
      setUnlockId('third');
      window.unlockHere('third');
    });
    expect(lockedAndUnlocked.errors).toEqual([expect.objectContaining({ reason: 'locked' })]);
    expectNothingLeft();
    // Without a lock the same confirmation sends it.
    expect(await confirmAfter(() => undefined)).toEqual({ txid: signedOnce().txid, errors: [] });
    expect(posted).toHaveLength(1);
  });

  it('when a Ledger signed it and the wallet has nothing to unlock', async () => {
    stored.unlockId = null;
    stored.wallets = [{ type: 'ledger', fingerprint: 'aabbccdd' }];
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    expect(await window.send(rawTx)).toBe(txid);
  });

  it('when it was signed after the unlock, here and in a window opened later', async () => {
    const window = await openWindow();
    setUnlockId(null);
    setUnlockId('second');
    window.unlockHere('second');
    const { rawTx, txid } = window.sign();
    expect(await window.send(rawTx)).toBe(txid);

    const later = await openWindow();
    const signed = later.sign();
    expect(await later.send(signed.rawTx)).toBe(txid);
    expect(posted).toHaveLength(2);
  });

  it.each([
    ['another wallet is stored', 'two', true],
    ['another wallet is stored and it did not hear of it', 'two', false],
    ['no wallet is stored', null, true],
    ['no wallet is stored and it did not hear of it', null, false],
  ])('not once %s, the same Secret Key or not', async (_label, next, isHeard) => {
    const window = await openWindow();
    const { rawTx } = window.sign();
    setWallet(next, isHeard ? {} : { heardBy: [] });
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason: 'wallet-changed' });
    expectNothingLeft();
  });

  it('not once its wallet was removed', async () => {
    const window = await openWindow();
    const { rawTx } = window.sign();
    stored.wallets = [{ ...software, fingerprint: '00000000' }];
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason: 'account-changed' });
    expectNothingLeft();
  });
});

// A plain send, a site's sendTransfer and its signPsbt with broadcast all go out by `broadcastTx`.
describe('a storage that takes no write', () => {
  async function sendFrom(window: Awaited<ReturnType<typeof openWindow>>, amount: bigint) {
    const tx = transaction();
    tx.updateOutput(0, { amount });
    const onError = vi.fn();
    const signed = window.sign(tx);
    answer = Promise.resolve(new Response(signed.txid));
    await window.broadcastTx({ tx: signed.rawTx, delayTime: 0, onError });
    return onError.mock.calls.flat().map((error: unknown) => error);
  }
  beforeEach(() => {
    taprootNote.call.mockResolvedValue({ userAcceptedRisk: true });
    vi.stubGlobal('chrome', {
      ...chrome,
      storage: {
        ...chrome.storage,
        local: { ...chrome.storage.local, set: () => Promise.reject(new Error('QUOTA_BYTES')) },
      },
    });
  });

  it('sends nothing whose coins it cannot note, also after the window was loaded again', async () => {
    worker.fillStorage();
    const refused = [expect.objectContaining({ reason: 'spent-coins-unreadable' })];
    expect(await sendFrom(await openWindow(), 8_000n)).toEqual(refused);
    expect(await sendFrom(await openWindow(), 8_000n)).toEqual(refused);
    expectNothingLeft();
  });

  it('refuses a second transaction with a noted coin, also after the window was loaded again', async () => {
    const window = await openWindow();
    expect(await sendFrom(window, 8_000n)).toEqual([]);
    worker.fillStorage();
    const refused = [expect.objectContaining({ reason: 'coin-already-spent' })];
    expect(await sendFrom(window, 7_000n)).toEqual(refused);
    expect(await sendFrom(await openWindow(), 7_000n)).toEqual(refused);
    expect(posted).toHaveLength(1);
  });
});

describe('another account or network between the signature and the send', () => {
  const changes = [
    ['another account', () => (stored.account.accountIndex = 0), 'account-changed'],
    [
      'the same place on another key',
      () => (stored.account.fingerprint = '11223344'),
      'account-changed',
    ],
    ['another network', () => (stored.networkId = 'testnet4'), 'network-changed'],
  ] as const;

  it.each(changes)('nothing is sent once it is %s', async (_label, change, reason) => {
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    change();
    // The window did not hear of it.
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason });
    // It did, and shows the account by now.
    Object.assign(shown, {
      accountIndex: stored.account.accountIndex,
      networkId: stored.networkId,
    });
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason });
    expectNothingLeft();
    // Back on the account it was signed for, it is sent.
    Object.assign(stored.account, { fingerprint: 'aabbccdd', accountIndex: 1 });
    stored.networkId = 'mainnet';
    expect(await window.send(rawTx)).toBe(txid);
  });

  it.each(changes)(
    'an earlier try stays unknown, and so do its coins: %s',
    async (_label, change) => {
      const window = await openWindow();
      const { rawTx, txid } = window.sign();
      answer = Promise.resolve(new Response('oops', { status: 502 }));
      await expect(window.send(rawTx)).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
      const noted = [...worker.session.entries()];
      expect(JSON.stringify(noted)).toContain(txid);
      expect(JSON.stringify(noted)).toContain('"accountId":"aabbccdd:1"');
      change();
      await expect(window.send(rawTx)).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
      expect([...worker.session.entries()]).toEqual(noted);
      expect(posted).toHaveLength(1);
    }
  );

  it('what is under way already is told as sent', async () => {
    const ends: ((response: Response) => void)[] = [];
    answer = new Promise(resolve => ends.push(resolve));
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    const told = window.send(rawTx);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    stored.account.accountIndex = 0;
    ends.forEach(end => end(new Response(txid)));
    expect(await told).toBe(txid);
    expect([...worker.session.keys()].sort()).toEqual(['cat21:own-sends', 'cat21:spent-coins']);
  });
});

describe('a wallet locked while its transaction is under way', () => {
  function notes() {
    return worker.session.get('cat21:spent-coins');
  }

  it.each([
    ['is told as sent', 'sent'],
    ['is told as unknown when the answer does not come', 'unclear'],
  ])('%s, and its coin stays noted', async (_label, outcome) => {
    const ends: ((response: Response | Promise<Response>) => void)[] = [];
    answer = new Promise(resolve => ends.push(resolve));
    function respond() {
      const response =
        outcome === 'sent'
          ? new Response(signedOnce().txid)
          : Promise.reject(new TypeError('Failed to fetch'));
      ends.forEach(end => end(response));
    }
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    const told = window.send(rawTx).then(
      sent => sent,
      (err: unknown) => err
    );
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    setUnlockId(null);
    setUnlockId('second');
    respond();
    if (outcome === 'sent') expect(await told).toBe(txid);
    else expect(await told).toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect(notes()).toEqual({
      [`${'aa'.repeat(32)}:1`]: expect.objectContaining({
        notes: [expect.objectContaining({ txid, outcome })],
      }),
    });
  });
});

describe('a coin of somebody else, noted for a transaction nobody knows of', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A window that signed over a coin the network has called unspent once, a minute ago. */
  async function beforeSecondAnswer() {
    const window = await openWindow();
    const [own, other, foreign] = ['aa', 'cc', 'bb'].map(byte => byte.repeat(32));
    const first = window.sign(transaction([own, foreign]));
    answer = Promise.resolve(new Response('oops', { status: 502 }));
    await expect(window.send(first.rawTx)).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);

    const second = window.sign(transaction([other, foreign]));
    answer = Promise.resolve(new Response(second.txid));
    vi.setSystemTime(Date.now() + RELEASE_MS);
    await expect(window.send(second.rawTx)).rejects.toMatchObject({ reason: 'coin-free-soon' });
    expect(posted).toHaveLength(1);
    vi.setSystemTime(Date.now() + SECOND_LOOK_MS);
    return { window, second };
  }

  it('pays for another one once the network said twice that it is unspent', async () => {
    const { window, second } = await beforeSecondAnswer();
    expect(await window.send(second.rawTx)).toBe(second.txid);
    expect(posted).toHaveLength(2);
  });

  it.each([
    ['locked', [null]],
    ['locked and unlocked', [null, 'second']],
  ])('sends nothing in a wallet %s before the answer that frees it', async (_label, unlocks) => {
    const { window, second } = await beforeSecondAnswer();
    const ends: ((spend: CoinSpend) => void)[] = [];
    spend = new Promise(resolve => ends.push(resolve));
    const asksBefore = asked;
    const told = window.send(second.rawTx).then(
      txid => txid,
      (err: unknown) => err
    );
    await vi.waitFor(() => expect(asked).toBe(asksBefore + 1));
    unlocks.forEach(unlock => setUnlockId(unlock));
    ends.forEach(end => end('unspent'));
    expect(await told).toMatchObject({ reason: 'locked' });
    expect(posted).toHaveLength(1);
    expect(JSON.stringify([...worker.session.values()])).not.toContain(second.txid);
  });
});

describe('the earlier sends a person confirmed', () => {
  it.each([
    ['go with the order', ['ef'.repeat(32)], { knownTries: ['ef'.repeat(32)] }],
    ['are not in it when there are none', [], {}],
  ])('%s', async (_label, knownTries, inOrder) => {
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    expect(await window.send(rawTx, { knownTries })).toBe(txid);
    expect(worker.orders()).toEqual([
      {
        rawTx,
        accountId: 'aabbccdd:1',
        isAccountNamedByRequest: false,
        unlockId: 'first',
        walletId: walletIdOf(rootOf(stored.wallet)),
        networkId: 'mainnet',
        isNetworkNamedBySite: false,
        replacedTxid: null,
        ...inOrder,
      },
    ]);
  });

  it('are txids, or nothing is sent', async () => {
    const window = await openWindow();
    const { rawTx } = window.sign();
    await expect(window.send(rawTx, { knownTries: ['not a txid'] })).rejects.toThrow();
    expectNothingLeft();
  });
});

describe('the network a window sends on', () => {
  it('is the one the site named', async () => {
    shown.networkId = 'regtest';
    shown.namedBySite = 'regtest';
    const window = await openWindow();
    const { rawTx, txid } = window.sign();
    expect(await window.send(rawTx)).toBe(txid);
    expect(posted).toEqual(['http://localhost:3011']);
  });

  it('is no other than the one that is set when no site named it', async () => {
    shown.networkId = 'testnet4';
    const window = await openWindow();
    const { rawTx } = window.sign();
    await expect(window.send(rawTx)).rejects.toMatchObject({ reason: 'network-changed' });
    expectNothingLeft();
  });
});
