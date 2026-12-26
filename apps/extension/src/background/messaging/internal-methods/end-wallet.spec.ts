/**
 * @test-kind integration
 * Real:   the service worker's answer to its internal messages, the removal, the stored lists
 * Faked:  chrome.storage and the lock manager, the monitors, the answers to sites, the log
 * Proves: the worker ends and removes only the wallet a window names, and says so
 */
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { freshLimits } from '@tests/unit/fresh-limits';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { walletIdOf } from '@shared/storage/wallet-of-window';

const wallet = storedRoot();
const WALLET_ID = walletIdOf(wallet);
/** Its encrypted Secret Key is missing, so nobody can name it. */
const [keyId] = wallet.softwareKeys.ids;
const keyless = {
  ...wallet.softwareKeys,
  entities: { [keyId]: { type: 'software', id: keyId } },
};
const local = {
  'persist:root': wallet,
  addressMonitorStore: ['an address'],
  logs: ['a line'],
  backgroundAnalyticsRequests: ['an event'],
  REACT_QUERY_OFFLINE_CACHE: '{}',
  'cat21:spend-ledger': { sats: 9 },
};
const session = {
  encryptionKey: 'key',
  walletUnlocked: true,
  walletUnlockId: 'unlock',
  'form-state-7': { recipient: 'bc1' },
  'cat21-request-1': { intent: {} },
  'cat21:spent-coins': 'notes',
};

const collaborators = vi.hoisted(() => ({
  drop: vi.fn(() => Promise.resolve()),
  watched: vi.fn<(addresses: unknown[]) => void>(),
}));
vi.mock('@background/messaging/undelivered-answers', () => ({
  dropUndelivered: collaborators.drop,
}));
vi.mock('@background/monitors/address-monitors/bitcoin-transaction-monitor', () => ({
  createBitcoinTransactionMonitor: () => ({ syncAddresses: collaborators.watched }),
}));

const logged = vi.hoisted(() => ({
  error: vi.fn<(message: string, details?: object) => void>(),
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
}));
vi.mock('@shared/logger', () => ({ logger: logged }));

let browser: ReturnType<typeof browserStorage>;
let locks: ReturnType<typeof lockManager>;
let send: (message: unknown, url?: string) => Promise<unknown>;
let isForgotten: () => boolean;

beforeEach(async () => {
  locks = lockManager();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  browser = browserStorage({ local, session });
  vi.stubGlobal('chrome', {
    storage: browser.chromeStorage,
    tabs: { onRemoved: { addListener: () => undefined } },
    runtime: { getURL: () => 'chrome-extension://us/' },
  });
  vi.resetModules();
  vi.clearAllMocks();
  const { internalBackgroundMessageHandler } = await import('./message-handler');
  const { forgetWithWallet } = await import('./end-wallet');
  const { initAddressMonitor } = await import('@background/monitors/address-monitor');
  await initAddressMonitor();
  const forget = vi.fn();
  forgetWithWallet(forget);
  isForgotten = () => forget.mock.calls.length === 1;
  send = (message, url = 'chrome-extension://us/index.html') =>
    new Promise(resolve => {
      void internalBackgroundMessageHandler(message as never, { url }, resolve);
    });
});
afterEach(() => vi.unstubAllGlobals());

describe('the removal of a wallet', () => {
  it('takes everything of it but what outlives it, and the site hears its answer after', async () => {
    collaborators.drop.mockReturnValue(new Promise(() => undefined));
    const answer = await send({ method: 'RemoveWallet', payload: { walletId: WALLET_ID } });
    expect(answer).toEqual({ result: 'done' });
    expect(browser.local.all()).toEqual({ ...freshLimits, 'cat21:spend-ledger': { sats: 9 } });
    expect(browser.session.all()).toEqual({ 'cat21:spent-coins': 'notes' });
    expect(collaborators.drop).toHaveBeenCalledTimes(1);
    expect(collaborators.watched).toHaveBeenLastCalledWith([]);
    expect(isForgotten()).toBe(true);
  });

  it.each(['another', null])('changes nothing for a window that names %s', async walletId => {
    const answer = await send({ method: 'RemoveWallet', payload: { walletId } });
    expect(answer).toEqual({ result: 'refused', refusal: 'changed' });
    expect(browser.local.all()).toEqual(local);
    expect(browser.session.all()).toEqual(session);
    expect(collaborators.drop).not.toHaveBeenCalled();
    expect(isForgotten()).toBe(false);
  });

  it.each(
    ['RemoveWallet', 'EndWalletUse'].flatMap(method =>
      [undefined, 2, 3, 4].map(version => ({ method, version }))
    )
  )(
    'is not done when neither the window nor the storage has a name: $method, version $version',
    async ({ method, version }) => {
      collaborators.drop.mockResolvedValue();
      await browser.local.put({
        'persist:root': { ...wallet, softwareKeys: keyless, _persist: { version } },
      });
      const was = browser.local.all();
      const answer = await send({ method, payload: {} });
      expect(answer).toEqual({ result: 'refused', refusal: 'changed' });
      expect(browser.local.all()).toEqual(was);
      expect(browser.session.all()).toEqual(session);
      expect(collaborators.drop).not.toHaveBeenCalled();
      expect(isForgotten()).toBe(false);
    }
  );

  it('is done too when the session cannot be listed, with the key that unlocks', async () => {
    browser.session.before.set('get', () => Promise.reject(new Error('IO error at encryptionKey')));
    const answer = await send({ method: 'RemoveWallet', payload: { walletId: WALLET_ID } });
    expect(answer).toEqual({ result: 'done' });
    expect(logged.error.mock.calls).toEqual([['The session could not be listed']]);
    expect(browser.local.all()).not.toHaveProperty(['persist:root']);
    const { encryptionKey: _, walletUnlocked: __, walletUnlockId: ___, ...others } = session;
    expect(browser.session.all()).toEqual(others);
  });

  it('is not said to be done when the storage fails', async () => {
    browser.local.before.set('remove', () => Promise.reject(new Error('IO error')));
    const answer = await send({ method: 'RemoveWallet', payload: { walletId: WALLET_ID } });
    expect(answer).toEqual({ result: 'refused', refusal: 'unknown' });
  });

  it('is asked for by the pages of the wallet alone', async () => {
    const message = { method: 'RemoveWallet', payload: { walletId: WALLET_ID } };
    expect(await send(message, 'https://site.example/')).toBeUndefined();
    expect(browser.local.all()).toEqual(local);
  });
});

describe('the removal of a damaged wallet', () => {
  const _persist = { version: 3, rehydrated: true };
  const damaged = { ...wallet, softwareKeys: keyless, _persist };
  const refused = { result: 'refused', refusal: 'changed' };

  it('takes what every removal takes', async () => {
    await browser.local.put({ 'persist:root': damaged });
    expect(await send({ method: 'RemoveDamagedWallet' })).toEqual({ result: 'done' });
    expect(browser.local.all()).toEqual({ ...freshLimits, 'cat21:spend-ledger': { sats: 9 } });
    expect(browser.session.all()).toEqual({ 'cat21:spent-coins': 'notes' });
    expect(collaborators.watched).toHaveBeenLastCalledWith([]);
    expect(isForgotten()).toBe(true);
  });

  it.each([
    ['a whole wallet', { ...wallet, _persist }],
    ['a state of a newer version', { ...damaged, _persist: { ..._persist, version: 4 } }],
    ['a state of an older version', { ...damaged, _persist: { ..._persist, version: 2 } }],
    ['a state without a version', { ...damaged, _persist: undefined }],
  ])('takes nothing of %s, whatever the window says', async (_, root) => {
    await browser.local.put({ 'persist:root': root });
    const was = browser.local.all();
    const message = { method: 'RemoveDamagedWallet', payload: { walletId: walletIdOf(root) } };
    expect(await send(message)).toEqual(refused);
    expect(browser.local.all()).toEqual(was);
    expect(browser.session.all()).toEqual(session);
    expect(collaborators.drop).not.toHaveBeenCalled();
    expect(isForgotten()).toBe(false);
  });

  it('takes nothing when another window stored a wallet before its turn', async () => {
    await browser.local.put({ 'persist:root': damaged });
    const turn = Promise.withResolvers<void>();
    void navigator.locks.request('cat21-stored-wallet', () => turn.promise);
    const answer = send({ method: 'RemoveDamagedWallet' });
    // The request stands in the line, so all it did before its turn is done.
    await vi.waitFor(() => expect(locks.open).toBe(2));
    await browser.local.put({ 'persist:root': { ...wallet, _persist } });
    turn.resolve();
    expect(await answer).toEqual(refused);
    expect(browser.local.all()).toEqual({ ...local, 'persist:root': { ...wallet, _persist } });
  });

  it('takes nothing when the storage does not say what is stored', async () => {
    await browser.local.put({ 'persist:root': damaged });
    browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    const answer = await send({ method: 'RemoveDamagedWallet' });
    expect(answer).toEqual({ result: 'refused', refusal: 'unreadable' });
    expect(browser.local.all()).toEqual({ ...local, 'persist:root': damaged });
  });

  it.each(['RemoveWallet', 'EndWalletUse', 'RemoveDamagedWallet'])(
    'and every other end is asked for by the pages of the wallet alone: %s',
    async method => {
      const root = method === 'RemoveDamagedWallet' ? damaged : wallet;
      await browser.local.put({ 'persist:root': root });
      const message = { method, payload: { walletId: WALLET_ID } };
      expect(await send(message, 'https://site.example/')).toBeUndefined();
      expect(browser.local.all()).toEqual({ ...local, 'persist:root': root });
      expect(collaborators.drop).not.toHaveBeenCalled();
      expect(isForgotten()).toBe(false);
    }
  );
});

describe('the end of a use', () => {
  it('waits for the sites, and removes nothing', async () => {
    const dropped = Promise.withResolvers<void>();
    collaborators.drop.mockReturnValue(dropped.promise);
    const answered = vi.fn();
    const answer = send({ method: 'EndWalletUse', payload: { walletId: WALLET_ID } }).then(
      answered
    );
    await vi.waitFor(() => expect(collaborators.drop).toHaveBeenCalled());
    expect(answered).not.toHaveBeenCalled();
    dropped.resolve();
    await answer;
    expect(answered).toHaveBeenCalledWith({ result: 'done' });
    expect(isForgotten()).toBe(true);
    expect(browser.local.all()).toEqual(local);
  });
});

describe('the end of a use that a window asks for', () => {
  it.each(['another', null])('ends nothing for one that names %s', async walletId => {
    collaborators.watched.mockClear();
    const answer = await send({ method: 'EndWalletUse', payload: { walletId } });
    expect(answer).toEqual({ result: 'refused', refusal: 'changed' });
    expect(collaborators.drop).not.toHaveBeenCalled();
    expect(collaborators.watched).not.toHaveBeenCalled();
    expect(isForgotten()).toBe(false);
  });
});

describe('the addresses to watch', () => {
  it.each([
    [WALLET_ID, ['new']],
    ['another', ['an address']],
  ])('are taken from the window of the stored wallet: %s', async (walletId, stored) => {
    const payload = { addresses: ['new'], walletId };
    await send({ method: 'AddressMonitorUpdated', payload });
    expect(browser.local.all()).toMatchObject({ addressMonitorStore: stored });
  });
});

describe('a list every window adds to', () => {
  it('takes a line of the stored wallet, and none of an older window', async () => {
    const { changeList } = await import('@shared/storage/appended-lists');
    const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
    await openStoredWallet();
    await changeList('logs', () => ['mine']);
    expect(browser.local.all()).toMatchObject({ logs: ['mine'] });
    await browser.local.put({ 'persist:root': storedRoot({ wallet: 'two' }) });
    await changeList('logs', () => ['old']);
    expect(browser.local.all()).toMatchObject({ logs: ['mine'] });
  });

  it('is handed out once, and not to an older window', async () => {
    const { takeList } = await import('@shared/storage/appended-lists');
    const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
    await openStoredWallet();
    expect(await takeList('backgroundAnalyticsRequests')).toEqual(['an event']);
    expect(await takeList('backgroundAnalyticsRequests')).toBeUndefined();
    await browser.local.put({
      'persist:root': storedRoot({ wallet: 'two' }),
      backgroundAnalyticsRequests: ['of the other'],
    });
    expect(await takeList('backgroundAnalyticsRequests')).toBeUndefined();
    expect(browser.local.all()).toMatchObject({ backgroundAnalyticsRequests: ['of the other'] });
  });

  it('loses no line when two are added at once', async () => {
    const { changeList } = await import('@shared/storage/appended-lists');
    function add(line: string) {
      return changeList('logs', logs => [...(Array.isArray(logs) ? logs : []), line]);
    }
    await Promise.all([add('b'), add('c')]);
    expect(browser.local.all()).toMatchObject({ logs: ['a line', 'b', 'c'] });
  });
});
