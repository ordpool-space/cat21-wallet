/**
 * @test-kind integration
 * Real:   the windows' store and start, the making, restoring and removing of a wallet, the
 *         notes of the coins, the records of the own sends, the sending
 * Faked:  chrome.storage and the lock manager, one of each for all windows; the network; the
 *         search for accounts with transactions; the web worker that stretches the password
 * Proves: a payment nobody knows the outcome of is told of after the same words got a new
 *         password, also when a window starts while it is stored. With other words, and with a
 *         wallet that is removed and restored, it goes, and its coin is held
 */
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex } from '@noble/hashes/utils';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { spendersNotAsked } from '@tests/unit/spenders-not-asked';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import { spendOf } from '@shared/cat21/spent-outpoints';

import { createOneAtATime } from './one-at-a-time';
import type { CoinSpend, Whereabouts } from './outspend-read';
import { createOwnSends } from './own-sends';
import type { NetworkTransaction } from './same-payment';
import { createSendTransaction } from './send-transaction';
import { createSpentCoins } from './spent-coins';

vi.mock('@shared/crypto/generate-encryption-key', () => ({
  // 48 bytes, as the real one gives.
  deriveEncryptionKey: ({ password, salt }: { password: string; salt: string }) =>
    Promise.resolve(bytesToHex(sha512(`${salt} ${password}`).slice(0, 48))),
}));
vi.mock('@app/common/account-restoration/account-restore', () => ({
  recurseAccountsForActivity: () => Promise.resolve(0),
}));

const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const OWNER = { accountId: '73c5da0a:0', network: NetworkIds.mainnet };
const ALICE = `0014${'a1'.repeat(20)}`;
const BOB = `0014${'b0'.repeat(20)}`;

/** A signed legacy transaction that spends output 5 of `parent` and pays 1,000 sats to `script`. */
function rawTx(script: string, parent: string) {
  const output = `e803000000000000${bytesToHex(new Uint8Array([script.length / 2]))}${script}`;
  return `0200000001${parent.repeat(32)}050000000151ffffffff01${output}${'00'.repeat(4)}`;
}
const TO_ALICE = rawTx(ALICE, '11');
const TO_BOB = rawTx(BOB, '22');

let browser: ReturnType<typeof browserStorage>;

async function openWindow() {
  vi.resetModules();
  const { persistor, store } = await import('@app/store');
  const { keyActions } = await import('@app/store/software-keys/software-key.actions');
  const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
  const restoring = await import('@app/common/phrase-to-restore');
  const wallet = await import('@shared/storage/wallet-of-window');
  const { removeLeftOver } = await import('@shared/storage/goes-with-wallet');
  const { askToRemoveWallet } = await import('@app/common/ask-worker');
  const { resetWallet } = await import('@leather.io/state');
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  // The start of the window does this and waits for nothing. Here its end is awaited.
  await removeLeftOver();

  async function setPassword(password: string, secretKey = WORDS) {
    const { bitcoinClient, bnsV2Client, stacksClient } = await import('@leather.io/query');
    await store.dispatch(
      keyActions.setWalletEncryptionPassword({
        password,
        restored: restoring.phraseToRestore(),
        shown: { secretKey, isShown: () => true },
        btcClient: bitcoinClient({ networkName: 'mainnet', basePath: 'http://localhost' }),
        bnsV2Client: bnsV2Client(),
        stxClient: stacksClient('http://localhost'),
      })
    );
    await persistor.flush();
  }
  return {
    /** As `use-send-transaction.ts` names it in an order. */
    walletId: () => wallet.ownWalletId() ?? null,
    async makeWallet(password: string) {
      store.dispatch(inMemoryKeyActions.generateWalletKey(WORDS));
      await setPassword(password);
    },
    /** "Forgot password?" with the words of the stored wallet (`use-sign-in.ts`). */
    async setNewPassword(password: string) {
      restoring.keepPhraseToRestore({
        secretKey: WORDS,
        isSameWallet: true,
        replacedId: wallet.ownWalletId() ?? '',
      });
      await setPassword(password);
    },
    /** The words of another wallet in place of the stored one, after the question. */
    async setOtherWords(password: string) {
      restoring.keepPhraseToRestore({
        secretKey: OTHER_WORDS,
        isSameWallet: false,
        replacedId: wallet.ownWalletId() ?? '',
      });
      await setPassword(password, OTHER_WORDS);
    },
    async remove() {
      await wallet.removeOwnWallet(askToRemoveWallet);
      store.dispatch(resetWallet());
      await persistor.flush();
    },
  };
}
type Page = Awaited<ReturnType<typeof openWindow>>;

/** The service worker's part, on the session storage the windows see. */
function serviceWorker() {
  const area = browser.session.api;
  const shared = { area, inTurn: createOneAtATime(), now: () => Date.now() };
  const coins = createSpentCoins({
    ...shared,
    readSpend: () => Promise.resolve<CoinSpend>('unspent'),
    ...spendersNotAsked,
  });
  const ownSends = createOwnSends({
    ...shared,
    coins,
    readWhereabouts: () => Promise.resolve<Whereabouts>({ is: 'unknown', isReplacedKnown: false }),
    readTransaction: () => Promise.reject<NetworkTransaction>(new Error('tx: HTTP 404')),
    readUnlockId: () => Promise.resolve(null),
  });
  const post = vi.fn((_url: string, raw: string) =>
    Promise.resolve(new Response(spendOf(raw).txid))
  );
  const sendTransaction = createSendTransaction({
    coins,
    ownSends,
    networkOf: id =>
      Promise.resolve(Object.values(defaultNetworksKeyedById).find(network => network.id === id)),
    conditions: [],
    post,
    keepSent: () => Promise.resolve(),
  });
  function send(page: Page, raw: string) {
    return sendTransaction({
      rawTx: raw,
      accountId: OWNER.accountId,
      isAccountNamedByRequest: false,
      unlockId: 'an unlock',
      walletId: page.walletId(),
      networkId: NetworkIds.mainnet,
      isNetworkNamedBySite: false,
      replacedTxid: null,
    });
  }
  return {
    coins,
    ownSends,
    send,
    /** The connection breaks before an answer. */
    async sendUnclear(page: Page, raw: string) {
      post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await expect(send(page, raw)).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
      return spendOf(raw).txid;
    },
  };
}
type Worker = ReturnType<typeof serviceWorker>;

beforeEach(async () => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  localStorage.clear();
  browser = browserStorage();
  vi.stubGlobal('chrome', {
    ...chrome,
    storage: browser.chromeStorage,
    tabs: { query: () => Promise.resolve([]), sendMessage: () => Promise.resolve() },
    windows: { getAll: () => Promise.resolve([]) },
    runtime: { sendMessage: () => Promise.resolve() },
  });
  vi.resetModules();
  const { endWalletUse, removeWallet } = await import(
    '@background/messaging/internal-methods/end-wallet'
  );
  Object.assign(chrome.runtime, {
    sendMessage(message: { method: string; payload?: { walletId: string | null } }) {
      const walletId = message.payload?.walletId ?? null;
      if (message.method === 'RemoveWallet') return removeWallet(walletId);
      if (message.method === 'EndWalletUse') return endWalletUse(walletId);
      return Promise.resolve();
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const passwords: [string, (page: Page) => Promise<void>][] = [
  ['with the password it had', () => Promise.resolve()],
  ['after the same words got a new password', page => page.setNewPassword('second password')],
];
const steps: [string, (page: Page, worker: Worker) => Promise<unknown>][] = [
  ['nothing else happened', () => Promise.resolve()],
  ['a page of the wallet was opened', () => openWindow()],
  ['somebody else was paid', (page, worker) => worker.send(page, TO_BOB)],
];

describe.each(passwords)('an unclear payment, %s', { timeout: 60_000 }, (_password, change) => {
  describe.each(steps)('and %s', (_step, happen) => {
    async function afterwards() {
      const page = await openWindow();
      await page.makeWallet('first password');
      const worker = serviceWorker();
      const txid = await worker.sendUnclear(page, TO_ALICE);
      const before = page.walletId();
      await change(page);
      await happen(page, worker);
      return { ...worker, before, page, txid };
    }

    it('is told before a second one to the same recipient', async () => {
      const { ownSends, txid } = await afterwards();
      expect((await ownSends.triesTo(OWNER, ALICE)).open).toEqual([txid]);
    });

    it('holds up a mint of an agent to the same recipient', async () => {
      const { ownSends, txid } = await afterwards();
      expect(await ownSends.holdingUpAgentNow(OWNER, ALICE)).toEqual([txid]);
    });

    it('has its line on Home', async () => {
      const { ownSends, txid } = await afterwards();
      expect(await ownSends.linesOf(OWNER)).toMatchObject([{ state: 'unclear', txid }]);
    });

    it('holds its coin', async () => {
      const { coins } = await afterwards();
      const [coin] = spendOf(TO_ALICE).outpoints;
      expect((await coins.touchedAmong([coin])).held).toEqual(new Map([[coin, 'unclear']]));
    });
  });
});

it('a new password gives the wallet another name', { timeout: 60_000 }, async () => {
  const page = await openWindow();
  await page.makeWallet('first password');
  const before = page.walletId();
  await page.setNewPassword('second password');
  expect(before).toEqual(expect.any(String));
  expect(page.walletId()).toEqual(expect.any(String));
  expect(page.walletId()).not.toBe(before);
});

const ROOT = 'persist:root';

it(
  'a new password is stored in one write, and a window that starts then keeps the payment',
  {
    timeout: 60_000,
  },
  async () => {
    const page = await openWindow();
    await page.makeWallet('first password');
    const { ownSends, sendUnclear } = serviceWorker();
    const txid = await sendUnclear(page, TO_ALICE);
    const { holdsWallet } = await import('@shared/storage/wallet-of-window');
    const { removeLeftOver } = await import('@shared/storage/goes-with-wallet');
    const states = new Array<unknown>();
    browser.chromeStorage.onChanged.addListener((changes, area) => {
      if (area === 'local' && ROOT in changes) states.push(changes[ROOT].newValue);
    });
    const starts = new Array<Promise<void>>();
    for (const step of ['get', 'set', 'remove'] as const) {
      let isStarted = false;
      browser.local.before.set(step, () => {
        if (isStarted) return;
        isStarted = true;
        starts.push(removeLeftOver());
      });
    }
    await page.setNewPassword('second password');
    await Promise.all(starts);

    expect(starts.length).toBeGreaterThan(1);
    expect(states.length).toBeGreaterThan(0);
    expect(states.map(holdsWallet)).toEqual(states.map(() => true));
    expect((await ownSends.triesTo(OWNER, ALICE)).open).toEqual([txid]);
  }
);

describe('an unclear payment, with other words in place of its own', { timeout: 60_000 }, () => {
  const OWN_SENDS = 'cat21:own-sends';
  it('goes, and its coin is held', async () => {
    const page = await openWindow();
    await page.makeWallet('first password');
    const { coins, sendUnclear } = serviceWorker();
    await sendUnclear(page, TO_ALICE);
    await page.setOtherWords('second password');
    expect(Object.keys(browser.session.all())).not.toContain(OWN_SENDS);
    const [coin] = spendOf(TO_ALICE).outpoints;
    expect((await coins.touchedAmong([coin])).held).toEqual(new Map([[coin, 'unclear']]));
  });

  it('goes also when it is the first one and is noted while the other words are stored', async () => {
    const page = await openWindow();
    await page.makeWallet('first password');
    const { sendUnclear } = serviceWorker();
    const before = page.walletId();
    const { walletIdOf } = await import('@shared/storage/wallet-of-window');
    let noted: unknown;
    browser.local.before.set('set', async () => {
      const root = browser.local.writes.at(-1)?.[ROOT];
      if (noted !== undefined || root === undefined || walletIdOf(root) === before) return;
      await sendUnclear(page, TO_ALICE);
      noted = browser.session.all()[OWN_SENDS];
    });
    await page.setOtherWords('second password');
    expect(noted).toMatchObject({ sends: [{ accountId: OWNER.accountId }] });
    expect(Object.keys(browser.session.all())).not.toContain(OWN_SENDS);
  });
});

it(
  'payments a removal left behind go before the same words are stored again',
  {
    timeout: 60_000,
  },
  async () => {
    const page = await openWindow();
    await page.makeWallet('first password');
    const { ownSends, sendUnclear } = serviceWorker();
    await sendUnclear(page, TO_ALICE);
    browser.session.before.set('remove', () => Promise.reject(new Error('IO error')));
    await page.remove();
    browser.session.before.delete('remove');
    expect((await ownSends.triesTo(OWNER, ALICE)).open).toHaveLength(1);
    await page.makeWallet('first password');
    expect((await ownSends.triesTo(OWNER, ALICE)).open).toEqual([]);
  }
);

/** What goes with a removal is told in the privacy policy ("When you remove the wallet"). */
describe.each([
  ['the password it had', 'first password'],
  ['a new password', 'second password'],
])('an unclear payment, removed and restored with %s', { timeout: 60_000 }, (_password, next) => {
  it.each(steps)('and %s: nothing tells of it, its coin is held', async (_step, happen) => {
    const page = await openWindow();
    await page.makeWallet('first password');
    const worker = serviceWorker();
    await worker.sendUnclear(page, TO_ALICE);
    const before = page.walletId();
    await page.remove();
    await page.makeWallet(next);
    expect(page.walletId()).toEqual(expect.any(String));
    expect(page.walletId()).not.toBe(before);
    await happen(page, worker);

    const { coins, ownSends, send } = worker;
    expect((await ownSends.triesTo(OWNER, ALICE)).open).toEqual([]);
    expect(await ownSends.holdingUpAgentNow(OWNER, ALICE)).toEqual([]);
    expect(await ownSends.linesOf(OWNER)).toEqual([]);
    const [coin] = spendOf(TO_ALICE).outpoints;
    expect((await coins.touchedAmong([coin])).held).toEqual(new Map([[coin, 'unclear']]));
    // Another transaction with that coin is refused, one with another coin goes out.
    await expect(send(page, rawTx(BOB, '11'))).rejects.toMatchObject({
      reason: 'coin-maybe-spent',
    });
    const second = rawTx(ALICE, '33');
    expect(await send(page, second)).toBe(spendOf(second).txid);
  });
});
