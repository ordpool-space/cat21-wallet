// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, the store with redux-persist, the search for
 *         accounts with a history, the client of the bitcoin API
 * Faked:  chrome, the network (it answers what an address was used for), argon2
 * Proves: a restored wallet gets all its accounts, also when the search for them did not end
 *         the first time, and only our server is asked for them
 */
import '@tests/unit/jsdom-bytes';

import { act, fireEvent, screen } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import {
  type OpenApp,
  ROOT,
  browser,
  closeApp,
  expectAsked,
  expectHomePage,
  lockedApp,
  loseKey,
  openApp,
  password,
  paste,
  quiet,
  restoreOther,
  unlock,
  ways,
  words,
} from '@tests/unit/app-window';
import { answerAtOnce } from '@tests/unit/password-worker';
import { storedLines } from '@tests/unit/stored-log';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import z from 'zod';

import { BITCOIN_API_BASE_URL_MAINNET, BITCOIN_API_BASE_URL_TESTNET4 } from '@leather.io/models';

import { RouteUrls } from '@shared/route-urls';
import { decodeText } from '@shared/utils/text-encoding';

vi.mock('pino', async () => (await import('@tests/unit/stored-log')).pinoOfTheBrowser());

/** The last account with a history; only its Taproot address has one. */
const LAST = 3;
let used: string[] = [];
/** The fingerprint of `words`. */
let fingerprint = '';
/** The search ends after 20 accounts in a row without history, the last one of them asked last. */
let lastAsked = '';
beforeAll(async () => {
  const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
  const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
    '../accounts/blockchain/bitcoin/native-segwit-account.hooks'
  );
  const { getTaprootMainnetAddressFromMnemonic } = await import(
    '../accounts/blockchain/bitcoin/taproot-account.hooks'
  );
  fingerprint = getMnemonicRootKeyFingerprint(words);
  used = [
    getNativeSegwitMainnetAddressFromMnemonic(words)(1).address ?? '',
    getTaprootMainnetAddressFromMnemonic(words)(LAST).address ?? '',
  ];
  lastAsked = getTaprootMainnetAddressFromMnemonic(words)(LAST + 20).address ?? 'none';
}, 60_000);

/** What the bitcoin API does with the question for the history of an address. */
type Server = 'answers' | 'gives no counts' | 'is down' | 'is silent' | 'waits';
const server: { does: Server; silentAfter: number } = { does: 'answers', silentAfter: Infinity };
/** Each question for the history of an address, at any server of the bitcoin API. */
const questions: string[] = [];
/** The questions of a server that waits. */
const waiting: (() => void)[] = [];
const historyOf = /\/api\/address\/([a-z0-9]+)$/u;

function answer(request: XMLHttpRequest, url: string) {
  const address = historyOf.exec(url)?.[1];
  const isAsked = address !== undefined;
  if (isAsked && server.does === 'waits') {
    questions.push(url);
    waiting.push(() => reply(request, address));
    return;
  }
  if (isAsked) questions.push(url);
  const does = questions.length > server.silentAfter ? 'is silent' : server.does;
  if (isAsked && does === 'is silent') return;
  reply(request, does === 'is down' ? undefined : address);
}
/** Without an address the server is down. */
function reply(request: XMLHttpRequest, address?: string) {
  const isAnswered = address !== undefined;
  const count = address !== undefined && used.includes(address) ? 2 : 0;
  const counts = { chain_stats: { tx_count: count }, mempool_stats: { tx_count: 0 } };
  const body = server.does === 'gives no counts' ? {} : counts;
  Object.defineProperties(request, {
    readyState: { value: 4 },
    status: { value: isAnswered ? 200 : 503 },
    responseText: { value: isAnswered ? JSON.stringify(body) : '' },
  });
  request.onreadystatechange?.(new Event('readystatechange'));
}
function answerAll() {
  server.does = 'answers';
  waiting.splice(0).forEach(answerOne => answerOne());
}
beforeEach(() => {
  server.does = 'answers';
  server.silentAfter = Infinity;
  questions.length = 0;
  waiting.length = 0;
  const urls = new WeakMap<XMLHttpRequest, string>();
  const { prototype } = XMLHttpRequest;
  vi.spyOn(prototype, 'open').mockImplementation(function open(this: XMLHttpRequest, _, url) {
    urls.set(this, String(url));
  });
  vi.spyOn(prototype, 'send').mockImplementation(function send(this: XMLHttpRequest) {
    setTimeout(() => answer(this, urls.get(this) ?? ''), 0);
  });
});

const searched = { timeout: 60_000 };
/** The wallet as it is stored: its last account, and whether the search is still open. */
function storedAccounts() {
  return z
    .object({
      chains: z.object({
        stx: z.record(
          z.string(),
          z.object({ highestAccountIndex: z.number(), isSearchOpen: z.boolean().optional() })
        ),
      }),
    })
    .parse(browser.local.all()[ROOT]).chains.stx;
}
const isOpen = { isSearchOpen: true };
/** A stored state with the note at a wallet, and nothing else changed. */
function withNote(root: unknown, of: string) {
  const record = z.record(z.string(), z.unknown());
  const state = record.parse(root);
  const chains = record.parse(state.chains);
  const stx = record.parse(chains.stx);
  const account = { ...record.parse(stx[of]), ...isOpen };
  return { ...state, chains: { ...chains, stx: { ...stx, [of]: account } } };
}
function lastAccount({ store }: OpenApp) {
  return store.getState().chains.stx[fingerprint]?.highestAccountIndex;
}
/** A person enters the Secret Key and sets a password. */
async function restore() {
  const app = await openApp(`/index.html#${RouteUrls.SignIn}`);
  await restoreHere();
  await expectHomePage();
  // Down, the server is asked for two addresses of five accounts, and the search ends. A window
  // that closes before still sends the rest, which the next one would count as its own.
  if (server.does === 'is down') {
    await vi.waitFor(() => expect(questions).toHaveLength(10), searched);
  }
  return app;
}
async function restoreHere() {
  await paste(words);
  await submitPassword();
  await vi.waitFor(() => expect(questions).not.toEqual([]), searched);
}
async function submitPassword() {
  answerAtOnce();
  fireEvent.change(await screen.findByTestId(OnboardingSelectors.NewPasswordInput), {
    target: { value: password },
  });
  await screen.findByText('Strong');
  const button = screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
}
/** A person makes a new wallet and copies its Secret Key. */
async function makeWallet() {
  // jsdom has none.
  Object.defineProperty(document, 'execCommand', { configurable: true, value: () => true });
  const app = await openApp(`/index.html#${RouteUrls.Onboarding}`);
  fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignUpBtn));
  await screen.findByTestId(OnboardingSelectors.BackUpSecretKeyBtn);
  const [key] = Object.values(app.store.getState().inMemoryKeys.keys);
  fireEvent.click(screen.getByTestId(SettingsSelectors.ShowSecretKeyBtn));
  await screen.findByText('Hide key');
  fireEvent.click(screen.getByTestId(SettingsSelectors.CopyKeyToClipboardBtn));
  const button = screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.BackUpSecretKeyBtn);
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await submitPassword();
  await expectHomePage();
  await quiet();
  return { ...app, secretKey: decodeText(key) };
}
/** In the same window, which does not load again. The real removal of the service worker answers. */
async function signOut() {
  const { sendToRemovingWorker } = await import('@tests/unit/removing-worker');
  Object.assign(chrome.runtime, { sendMessage: sendToRemovingWorker });
  fireEvent.keyDown(screen.getByTestId(SettingsSelectors.SettingsMenuBtn), { key: 'Enter' });
  fireEvent.click(await screen.findByTestId(SettingsSelectors.SignOutListItem));
  fireEvent.click(await screen.findByTestId(SettingsSelectors.SignOutConfirmHasBackupCheckbox));
  fireEvent.click(screen.getByTestId(SettingsSelectors.SignOutConfirmPasswordDisable));
  const confirm = screen.getByTestId<HTMLButtonElement>(
    SettingsSelectors.BtnSignOutActuallyDeleteWallet
  );
  await vi.waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await screen.findByTestId(OnboardingSelectors.SignInLink);
}
/**
 * The entries that leave the storage from here on. The window stores its empty state soon after
 * a removal, so what is stored then does not show whether the wallet was removed.
 */
function noteRemovals() {
  const removals: string[] = [];
  browser.chromeStorage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue === undefined) removals.push(key);
    }
  });
  return removals;
}
/** Whether a text is anywhere in what the browser stores for the wallet. */
function isStored(text: string | undefined) {
  const stored = [browser.local.all(), browser.session.all(), { ...localStorage }];
  return text !== undefined && JSON.stringify(stored).includes(text);
}
/** The window a site opens for a request that names testnet4. */
async function requestOfSite() {
  const { createRequestEncoder, getAddresses } = await import('@leather.io/rpc');
  const query = new URLSearchParams({
    origin: 'https://site.example',
    tabId: '7',
    requestId: 'one',
    network: 'testnet4',
    rpcRequest: createRequestEncoder(getAddresses.request).encode({
      jsonrpc: '2.0',
      id: 'one',
      method: 'getAddresses',
    }),
  });
  return `/popup.html#${RouteUrls.RpcGetAddresses}?${query.toString()}`;
}
/** The wallet is locked, and the person enters the Secret Key instead of the password there. */
async function restoreInRequestWindow() {
  const app = await lockedApp(await requestOfSite());
  fireEvent.click(await screen.findByText('Forgot password?'));
  await screen.findByTestId('mnemonic-input-1');
  await restoreHere();
  return app;
}
/** The next window of the wallet, which is still unlocked. */
async function openAgain(address = '/index.html#/') {
  await closeApp();
  questions.length = 0;
  const app = await openApp(address);
  return app;
}

describe('the accounts of a restored wallet', { timeout: 180_000 }, () => {
  it('are found by the first search', async () => {
    const app = await restore();
    await vi.waitFor(() => expect(lastAccount(app)).toBe(LAST), searched);
  });

  it('are all there after the next opening when the server did not answer at first', async () => {
    server.does = 'is down';
    expect(lastAccount(await restore())).toBe(0);
    server.does = 'answers';
    const app = await openAgain();
    await expectHomePage();
    await vi.waitFor(() => expect(lastAccount(app)).toBe(LAST), searched);
  });

  it('are all there after the next opening when the window closed during the search', async () => {
    server.silentAfter = 12;
    expect(lastAccount(await restore())).toBe(0);
    await vi.waitFor(() => expect(questions.length).toBeGreaterThan(12), searched);
    server.silentAfter = Infinity;
    const app = await openAgain();
    await expectHomePage();
    await vi.waitFor(() => expect(lastAccount(app)).toBe(LAST), searched);
  });

  it('are asked of our server alone when a site named testnet4 and the password is forgotten', async () => {
    const app = await restoreInRequestWindow();
    const { selectCurrentNetwork } = await import('../networks/networks.selectors');
    expect(selectCurrentNetwork(app.store.getState()).id).toBe('testnet4');
    await vi.waitFor(() => expect(questions.length).toBeGreaterThan(9), searched);
    expect(questions.filter(url => url.startsWith(BITCOIN_API_BASE_URL_TESTNET4))).toEqual([]);
    expect(questions.filter(url => !url.startsWith(BITCOIN_API_BASE_URL_MAINNET))).toEqual([]);
    await vi.waitFor(() => expect(lastAccount(app)).toBe(LAST), searched);
  });

  it('are searched for until a search ended, and not again after it', async () => {
    server.does = 'is down';
    await restore();
    expect(storedAccounts()[fingerprint]).toMatchObject(isOpen);
    await openAgain();
    await quiet();
    expect(questions).not.toEqual([]);
    expect(storedAccounts()[fingerprint]).toMatchObject(isOpen);
    server.does = 'answers';
    await openAgain();
    await vi.waitFor(
      () => expect(storedAccounts()[fingerprint]).toEqual({ highestAccountIndex: LAST }),
      searched
    );
    await openAgain();
    await quiet();
    expect(questions).toEqual([]);
  });

  it.each(['the restore', 'the next opening'])(
    'are searched for once in the window of %s, also when the server does not answer',
    async when => {
      server.does = 'is down';
      let app = await restore();
      if (when === 'the next opening') app = await openAgain();
      await quiet();
      expect(questions).not.toEqual([]);
      questions.length = 0;
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await expectHomePage();
      await quiet();
      expect(questions).toEqual([]);
      expect(storedAccounts()[fingerprint]).toMatchObject(isOpen);
    }
  );

  it('are not searched for later in the window of a request', async () => {
    server.does = 'is down';
    await restore();
    server.does = 'answers';
    const app = await openAgain(await requestOfSite());
    await quiet();
    expect(app.router.state.location.pathname).toBe(RouteUrls.RpcGetAddresses);
    expect(questions).toEqual([]);
    expect(storedAccounts()[fingerprint]).toMatchObject(isOpen);
    const own = await openAgain();
    await vi.waitFor(() => expect(lastAccount(own)).toBe(LAST), searched);
    // It hears of no address of this wallet from the later search either.
    expect(questions.filter(url => !url.startsWith(BITCOIN_API_BASE_URL_MAINNET))).toEqual([]);
  });

  it('are asked of our server alone at the next opening of a wallet on testnet4', async () => {
    server.does = 'is down';
    const { store } = await restore();
    const { networksSlice } = await import('../networks/networks.slice');
    act(() => void store.dispatch(networksSlice.actions.changeNetwork('testnet4')));
    server.does = 'answers';
    const app = await openAgain();
    const { selectCurrentNetwork } = await import('../networks/networks.selectors');
    expect(selectCurrentNetwork(app.store.getState()).id).toBe('testnet4');
    await vi.waitFor(() => expect(lastAccount(app)).toBe(LAST), searched);
    expect(questions.filter(url => !url.startsWith(BITCOIN_API_BASE_URL_MAINNET))).toEqual([]);
  });
});

describe('a search for accounts', { timeout: 180_000 }, () => {
  /** A window whose search waits for the server: the one of the restore, or the next one. */
  async function searching(window: string) {
    server.does = window === 'first' ? 'waits' : 'is down';
    const app = await restore();
    if (window === 'first') return app;
    server.does = 'waits';
    const next = await openAgain();
    await vi.waitFor(() => expect(questions).not.toEqual([]), searched);
    return next;
  }

  it.each([
    { window: 'first', added: 5, last: 5 },
    { window: 'next', added: 5, last: 5 },
    { window: 'next', added: 1, last: LAST },
  ])(
    'keeps the $added accounts a person adds in the $window window meanwhile, and the chosen one',
    async ({ window, added, last }) => {
      const app = await searching(window);
      const { createNewAccount } = await import('../chains/stx-chain.actions');
      for (let i = 0; i < added; i += 1) {
        act(() => void app.store.dispatch(createNewAccount(fingerprint)));
      }
      const chosen = { fingerprint, accountIndex: added };
      expect(app.store.getState().active.account).toEqual(chosen);
      answerAll();
      await vi.waitFor(() => expect(storedAccounts()[fingerprint].isSearchOpen).toBeUndefined(), {
        timeout: 60_000,
      });
      expect([lastAccount(app), storedAccounts()[fingerprint].highestAccountIndex]).toEqual([
        last,
        last,
      ]);
      expect(app.store.getState().active.account).toEqual(chosen);
    }
  );

  it.each<[Server, object]>([
    ['gives no counts', { error: 'Error', server: 'https://api.ordpool.space' }],
    ['is down', { error: 'AxiosError', status: 503, server: 'https://api.ordpool.space' }],
  ])(
    'leaves the kind of its error in the stored log when the server %s, and no address',
    async (does, kept) => {
      await searching('first');
      server.does = does;
      waiting.splice(0).forEach(answerOne => answerOne());
      const failed = 'Recursive account activity lookup failed';
      function linesOfSearch() {
        return storedLines(browser.local.all().logs).filter(([, message]) => message === failed);
      }
      await vi.waitFor(() => expect(linesOfSearch()).not.toEqual([]), searched);
      // The rest of its questions, which the next window would count as its own.
      await vi.waitFor(() => expect(questions).toHaveLength(10), searched);
      await quiet();
      expect(linesOfSearch()).toEqual([['error', failed, kept]]);
      const text = JSON.stringify(browser.local.all().logs);
      expect(questions.filter(url => text.includes(url.split('/').at(-1) ?? ''))).toEqual([]);
    }
  );

  it('keeps the accounts of its own window whose write was refused', async () => {
    const app = await searching('next');
    const refused = vi.fn(() => Promise.reject(new Error('QUOTA_BYTES')));
    browser.local.before.set('set', refused);
    const { createNewAccount } = await import('../chains/stx-chain.actions');
    for (let i = 0; i < 5; i += 1) {
      act(() => void app.store.dispatch(createNewAccount(fingerprint)));
    }
    await vi.waitFor(() => expect(refused).toHaveBeenCalled());
    expect(storedAccounts()[fingerprint].highestAccountIndex).toBe(0);
    browser.local.before.delete('set');
    answerAll();
    await vi.waitFor(() => expect(questions.some(url => url.endsWith(lastAsked))).toBe(true), {
      timeout: 60_000,
    });
    await quiet();
    expect(lastAccount(app)).toBe(5);
    // Not all it has is stored, so the search is not over.
    expect(storedAccounts()[fingerprint]).toMatchObject(isOpen);
  });

  it('keeps the accounts another window stored, whose search ended before', async () => {
    const app = await searching('next');
    const root = z.object({}).passthrough().parse(browser.local.all()[ROOT]);
    const stx = { [fingerprint]: { highestAccountIndex: 5, currentAccountStacksDescriptor: '' } };
    await browser.local.put({ [ROOT]: { ...root, chains: { stx } } });
    answerAll();
    await vi.waitFor(() => expect(lastAccount(app)).toBe(5), searched);
    await quiet();
    expect(storedAccounts()[fingerprint]).toEqual({ highestAccountIndex: 5 });
  });

  it.each(['was replaced', 'was removed'] as const)(
    'gives nothing to the browser when the wallet %s meanwhile, and asks for no further accounts',
    async way => {
      const app = await searching('next');
      await act(() => ways[way]());
      const before = browser.local.all()[ROOT];
      answerAll();
      await quiet();
      expect(browser.local.all()[ROOT]).toEqual(before);
      // Two addresses of each of the five accounts it was asking for.
      expect(questions).toHaveLength(10);
      expect(lastAccount(app) ?? 0).toBe(0);
    }
  );

  it('stays open when the accounts it found were not stored', async () => {
    const app = await searching('next');
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    answerAll();
    await vi.waitFor(() => expect(lastAccount(app)).toBe(LAST), searched);
    await quiet();
    expect(app.store.getState().chains.stx[fingerprint].isSearchOpen).toBe(true);
    expect(storedAccounts()[fingerprint]).toMatchObject({ highestAccountIndex: 0, ...isOpen });
    browser.local.before.delete('set');
    const next = await openAgain();
    await vi.waitFor(() => expect(lastAccount(next)).toBe(LAST), searched);
  });

  it('changes nothing but its note when it ends for a wallet in place of another', async () => {
    server.does = 'is down';
    const app = await openApp(`/index.html#${RouteUrls.Onboarding}`);
    fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignInLink));
    await restoreHere();
    await restoreOther(app);
    await quiet();
    questions.length = 0;
    server.does = 'waits';
    await submitPassword();
    await vi.waitFor(() => expect(questions).not.toEqual([]), searched);
    await expectHomePage();
    const [other] = app.store.getState().softwareKeys.ids;
    expect(other).not.toBe(fingerprint);
    expect(storedAccounts()[other]).toMatchObject(isOpen);
    answerAll();
    await vi.waitFor(() => expect(storedAccounts()[other].isSearchOpen).toBeUndefined(), searched);
    await quiet();
    const states = browser.local.writes.flatMap(items => (ROOT in items ? [items[ROOT]] : []));
    const [before, last] = states.slice(-2);
    expect(before).toMatchObject({ chains: { stx: { [other]: isOpen } } });
    expect(last).not.toEqual(before);
    expect(withNote(last, other)).toEqual(before);
  });

  it('is noted in the step that stores the restored wallet', async () => {
    server.does = 'is down';
    await restore();
    const writes = browser.local.writes.filter(items =>
      JSON.stringify(items[ROOT] ?? null).includes('encryptedSecretKey')
    );
    expect(writes[0][ROOT]).toMatchObject({ chains: { stx: { [fingerprint]: isOpen } } });
  });

  it('is noted when nobody noted where the words are from', async () => {
    server.does = 'is down';
    const app = await openApp(`/index.html#${RouteUrls.Onboarding}`);
    await screen.findByTestId(OnboardingSelectors.SignUpBtn);
    const { inMemoryKeyActions } = await import('../in-memory-key/in-memory-key.actions');
    const { keepBackedUp } = await import('@app/common/backed-up-key');
    keepBackedUp(words);
    act(() => void app.store.dispatch(inMemoryKeyActions.generateWalletKey(words)));
    await act(() => app.router.navigate(RouteUrls.SetPassword));
    await submitPassword();
    await expectHomePage();
    await quiet();
    expect(storedAccounts()[fingerprint]).toMatchObject(isOpen);
  });

  it('is not noted for a wallet that is made here', async () => {
    server.does = 'is down';
    const { store } = await makeWallet();
    const [made] = store.getState().softwareKeys.ids;
    expect(storedAccounts()).toEqual({ [made]: { highestAccountIndex: 0 } });
    expect(JSON.stringify(browser.local.writes)).not.toContain('isSearchOpen');
  });

  it('is noted when the words of a wallet made here are entered after signing out', async () => {
    server.does = 'is down';
    const { store, secretKey } = await makeWallet();
    const { ids, entities, salt } = store.getState().softwareKeys;
    const [made] = ids;
    // The accounts are stored under the fingerprint of the wallet.
    const marks = [made, entities[made]?.encryptedSecretKey, salt];
    expect(marks.map(isStored)).toEqual([true, true, true]);
    const removals = noteRemovals();
    await signOut();
    expect(removals).toContain(ROOT);
    await quiet();
    expect([...marks, secretKey].map(isStored)).toEqual([false, false, false, false]);
    fireEvent.click(screen.getByTestId(OnboardingSelectors.SignInLink));
    await screen.findByTestId('mnemonic-input-1');
    await paste(secretKey);
    await submitPassword();
    await expectHomePage();
    await quiet();
    expect(storedAccounts()).toEqual({ [made]: { highestAccountIndex: 0, ...isOpen } });
  });
});
