// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the signing hook of a window, its check of the stored wallet, its record of signatures
 * Faked:  chrome.storage with its events, the lock manager, the keys and the device
 * Proves: a window signs, and hands out what a device signed, only for the wallet it was opened
 *         with, and signs only for the account and the network that are set, in the unlock its
 *         keys come from
 */
import '@tests/unit/jsdom-bytes';

import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedLedgerRoot, storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PAYMENT = btc.p2wpkh(pubECDSA(new Uint8Array(32).fill(1)));
const CHANGED = 'Your wallet was changed in another window, so nothing was signed.';
const UNREADABLE = 'The wallet could not read its own state, so nothing was signed. Try again.';
const OTHER_OWNER =
  'The wallet is on another account or network now, so nothing was signed this time. Start again.';
const LOCKED = 'The wallet was locked, so nothing was signed.';
const LOCKED_AFTER =
  'The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.';
const ROOT = 'persist:root';
const ID = 'walletUnlockId';
const another = { [ROOT]: storedRoot({ wallet: 'two' }) };

const mocks = vi.hoisted(() => ({
  type: 'software',
  sign: vi.fn<() => void>(),
  device: vi.fn<() => Promise<unknown>>(),
  toDevice: vi.fn<() => void>(),
  /** The account and the network in the window. */
  shown: { fingerprint: 'aabbccdd', accountIndex: 0, networkId: 'mainnet' },
  isNetworkNamed: false,
  hasSwitched: false,
  /** What the address of the window names. */
  address: new URLSearchParams(),
}));
vi.mock('@app/common/use-wallet-type', () => ({
  useWalletType: () => ({ whenWallet: (steps: Record<string, unknown>) => steps[mocks.type] }),
}));
vi.mock('react-router', () => ({ useLocation: () => ({}) }));
vi.mock('@app/features/ledger/hooks/use-ledger-navigate', () => ({
  useLedgerNavigate: () => ({ toConnectAndSignBitcoinTransactionStep: mocks.toDevice }),
}));
vi.mock('@app/features/ledger/flows/bitcoin-tx-signing/bitcoin-tx-signing-event-listeners', () => ({
  listenForBitcoinTxLedgerSigning: mocks.device,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
  useCurrentNetworkId: () => mocks.shown.networkId,
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useAppRequestedNetworkId: () => (mocks.isNetworkNamed ? mocks.shown.networkId : undefined),
}));
vi.mock('@app/store/ui/ui.hooks', () => ({
  useHasSwitchedAccounts: () => ({ hasSwitched: mocks.hasSwitched }),
}));
vi.mock('@app/common/initial-search-params', () => ({ initialSearchParams: mocks.address }));
vi.mock('../../account', () => ({ useCurrentAccountId: () => mocks.shown }));
vi.mock('./bitcoin-keychain', () => ({
  useBitcoinSoftwareSignerLookup: () => () => () => ({ signAtIndex: mocks.sign }),
}));
vi.mock('./native-segwit-account.hooks', () => ({}));
vi.mock('./taproot-account.hooks', () => ({}));

let browser: ReturnType<typeof browserStorage>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.device.mockResolvedValue('what the device signed');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  Object.assign(mocks, { isNetworkNamed: false, hasSwitched: false });
  Object.assign(mocks.shown, { accountIndex: 0, networkId: 'mainnet' });
  for (const name of [...mocks.address.keys()]) mocks.address.delete(name);
  browser = browserStorage({
    local: { [ROOT]: storedRoot() },
    session: { [ID]: 'this unlock' },
  });
  vi.stubGlobal('chrome', { storage: browser.chromeStorage });
});
afterEach(() => vi.unstubAllGlobals());

async function openWindow(
  type: string,
  unlockId: string | null = 'this unlock',
  { hasReadWallet = true } = {}
) {
  mocks.type = type;
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { useSignBitcoinTx } = await import('./bitcoin.hooks');
  const { hasSignedHere, keepUnlockId } = await import('@app/store/unlock-id');
  if (hasReadWallet) await openStoredWallet();
  keepUnlockId(unlockId);
  const tx = new btc.Transaction();
  const witnessUtxo = { script: PAYMENT.script, amount: 10_000n };
  tx.addInput({ txid: 'aa'.repeat(32), index: 0, witnessUtxo });
  tx.addOutput({ script: PAYMENT.script, amount: 9_000n });
  const { result } = renderHook(() => useSignBitcoinTx());
  const signingConfig = [{ index: 0, derivationPath: "m/84'/0'/0'/0/0" }];
  return { sign: () => result.current(tx.toPSBT(), signingConfig), hasSignedHere };
}

function expectNothingSigned(hasSignedHere: () => boolean) {
  expect(mocks.sign).not.toHaveBeenCalled();
  expect(mocks.toDevice).not.toHaveBeenCalled();
  expect(hasSignedHere()).toBe(false);
}

describe.each(['software', 'ledger'])('with a %s wallet', type => {
  it('it signs nothing before the start of the window has read the wallet', async () => {
    const { sign, hasSignedHere } = await openWindow(type, 'this unlock', { hasReadWallet: false });
    await expect(sign()).rejects.toThrow(UNREADABLE);
    expectNothingSigned(hasSignedHere);
  });

  it('it signs for its own', async () => {
    const { sign, hasSignedHere } = await openWindow(type);
    await sign();
    expect(type === 'ledger' ? mocks.toDevice : mocks.sign).toHaveBeenCalledTimes(1);
    expect(hasSignedHere()).toBe(true);
  });

  it.each([
    ['another one is stored', another, true],
    ['another one is stored and it did not hear of it', another, false],
    ['none is stored', null, true],
    ['none is stored and it did not hear of it', null, false],
  ])('it signs nothing once %s', async (_, next, isHeard) => {
    const { sign, hasSignedHere } = await openWindow(type);
    if (!isHeard) browser.stopTelling();
    if (next) await browser.local.put(next);
    else await browser.chromeStorage.local.remove(ROOT);
    await expect(sign()).rejects.toThrow(CHANGED);
    expectNothingSigned(hasSignedHere);
  });

  it('it signs nothing when the storage cannot be read', async () => {
    const { sign, hasSignedHere } = await openWindow(type);
    browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    await expect(sign()).rejects.toThrow(UNREADABLE);
    expectNothingSigned(hasSignedHere);
  });
});

const others = [
  ['another account', { accountIndex: 1 }],
  ['the same place on another key', { fingerprint: '11223344' }],
  ['another network', { networkId: 'testnet4' }],
] as const;

describe.each(['software', 'ledger'])('with a %s wallet that is by now on', type => {
  // The window did not hear of it: it shows and signs for the account before.
  it.each(others)('%s it signs nothing, and on its own again it signs', async (_, other) => {
    const { sign, hasSignedHere } = await openWindow(type);
    await browser.local.put({ [ROOT]: storedRoot(other) });
    await expect(sign()).rejects.toThrow(OTHER_OWNER);
    expectNothingSigned(hasSignedHere);
    await browser.local.put({ [ROOT]: storedRoot() });
    await sign();
    expect(hasSignedHere()).toBe(true);
  });
});

it.each(others)('a window opened for one request says how to start again: %s', async (_, other) => {
  mocks.address.set('cat21RequestId', 'a request');
  const { sign, hasSignedHere } = await openWindow('software');
  await browser.local.put({ [ROOT]: storedRoot(other) });
  await expect(sign()).rejects.toThrow(
    'The wallet is on another account or network now, so nothing was signed this time. Close this window and start again.'
  );
  expectNothingSigned(hasSignedHere);
});

describe('a request that names', () => {
  it('its account is signed for that one, whichever is active', async () => {
    mocks.address.set('accountIndex', '2');
    mocks.shown.accountIndex = 2;
    const { sign, hasSignedHere } = await openWindow('software');
    await sign();
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(hasSignedHere()).toBe(true);
  });

  it.each([
    ['above the last one of the wallet', { highestAccountIndex: 1 }],
    ['of a key the wallet does not have', { fingerprint: '11223344' }],
  ])('an account %s gets no signature', async (_label, stored) => {
    mocks.address.set('accountIndex', '2');
    mocks.shown.accountIndex = 2;
    const { sign, hasSignedHere } = await openWindow('software');
    await browser.local.put({ [ROOT]: storedRoot(stored) });
    await expect(sign()).rejects.toThrow(OTHER_OWNER);
    expectNothingSigned(hasSignedHere);
  });

  it('its account names nothing any more once the person switched', async () => {
    mocks.address.set('accountIndex', '2');
    mocks.hasSwitched = true;
    mocks.shown.accountIndex = 1;
    const { sign, hasSignedHere } = await openWindow('software');
    await expect(sign()).rejects.toThrow('The wallet is on another account or network now');
    expectNothingSigned(hasSignedHere);
  });

  it('its network is signed on that one, for the active account only', async () => {
    Object.assign(mocks, { isNetworkNamed: true });
    mocks.shown.networkId = 'testnet4';
    const { sign } = await openWindow('software');
    await sign();
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    await browser.local.put({ [ROOT]: storedRoot({ accountIndex: 1 }) });
    await expect(sign()).rejects.toThrow(OTHER_OWNER);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['text', 'no state', CHANGED],
  ['a wallet without its accounts', { ...storedRoot(), active: undefined }, UNREADABLE],
])('it signs nothing when what is stored is %s', async (_, root, told) => {
  const { sign, hasSignedHere } = await openWindow('software');
  await browser.local.put({ [ROOT]: root });
  await expect(sign()).rejects.toThrow(told);
  expectNothingSigned(hasSignedHere);
});

it('hands out nothing a device signed when the wallet changed meanwhile', async () => {
  const { sign } = await openWindow('ledger');
  browser.stopTelling();
  mocks.device.mockImplementation(async () => {
    await browser.local.put(another);
    return 'what the device signed';
  });
  await expect(sign()).rejects.toThrow(
    'Your wallet was changed in another window, so nothing was sent.'
  );
  expect(mocks.toDevice).toHaveBeenCalledTimes(1);
});

it('hands out nothing a device signed when the storage cannot be read any more', async () => {
  const { sign } = await openWindow('ledger');
  mocks.device.mockImplementation(() => {
    browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
    return Promise.resolve('what the device signed');
  });
  await expect(sign()).rejects.toThrow(
    'The wallet could not read its own state, so nothing was sent.'
  );
  expect(mocks.toDevice).toHaveBeenCalledTimes(1);
});

/** What a lock leaves behind, and what an unlock after it does. */
const locks: [string, () => Promise<void>][] = [
  ['was locked', () => browser.chromeStorage.session.remove(ID)],
  ['was locked and unlocked again', () => browser.session.put({ [ID]: 'the next unlock' })],
];

describe.each(['software', 'ledger'])('with a %s wallet that has a password', type => {
  function signer() {
    return type === 'ledger' ? mocks.toDevice : mocks.sign;
  }

  it.each(locks)('it signs nothing once it %s and the window missed it', async (_, lock) => {
    const { sign, hasSignedHere } = await openWindow(type);
    browser.stopTelling();
    await lock();
    await expect(sign()).rejects.toThrow(LOCKED);
    expectNothingSigned(hasSignedHere);
  });

  it('it signs nothing when the service worker locked it, which sends no message', async () => {
    const { sign, hasSignedHere } = await openWindow(type);
    await browser.chromeStorage.session.remove(ID);
    await expect(sign()).rejects.toThrow(LOCKED);
    expectNothingSigned(hasSignedHere);
  });

  it('it signs nothing when it is locked during the last look at the wallet', async () => {
    const { sign, hasSignedHere } = await openWindow(type);
    browser.stopTelling();
    browser.local.before.set('get', () => browser.chromeStorage.session.remove(ID));
    await expect(sign()).rejects.toThrow(LOCKED);
    expectNothingSigned(hasSignedHere);
  });

  it('it signs nothing when neither the session nor the window has an unlock', async () => {
    const { sign, hasSignedHere } = await openWindow(type, null);
    await browser.chromeStorage.session.remove(ID);
    await expect(sign()).rejects.toThrow(LOCKED);
    expectNothingSigned(hasSignedHere);
  });

  it('it signs nothing when nobody can say whether it is locked', async () => {
    const { sign, hasSignedHere } = await openWindow(type);
    browser.session.before.set('get', () => Promise.reject(new Error('IO error')));
    await expect(sign()).rejects.toThrow(UNREADABLE);
    expectNothingSigned(hasSignedHere);
  });

  it('it still signs after another window unlocked it with no lock in between', async () => {
    const { sign } = await openWindow(type);
    await browser.session.put({ [ID]: 'the next unlock' });
    await sign();
    expect(signer()).toHaveBeenCalledTimes(1);
  });

  it('it hands out no signature when it was locked meanwhile, and does not say that none was made', async () => {
    const { sign } = await openWindow(type);
    browser.stopTelling();
    signer().mockImplementation(() => void browser.session.put({ [ID]: 'the next unlock' }));
    await expect(sign()).rejects.toThrow(LOCKED_AFTER);
    expect(signer()).toHaveBeenCalledTimes(1);
  });

  it('it hands out no signature when it was locked and unlocked in this window meanwhile', async () => {
    const { sign } = await openWindow(type);
    const { keepUnlockId } = await import('@app/store/unlock-id');
    signer().mockImplementation(() => {
      void browser.session.put({ [ID]: undefined });
      void browser.session.put({ [ID]: 'the next unlock' });
      keepUnlockId('the next unlock');
    });
    await expect(sign()).rejects.toThrow(LOCKED_AFTER);
  });

  it('it hands out no signature when nobody can say whether it was locked meanwhile', async () => {
    const { sign } = await openWindow(type);
    signer().mockImplementation(() => {
      browser.session.before.set('get', () => Promise.reject(new Error('IO error')));
    });
    await expect(sign()).rejects.toThrow(
      'The wallet could not read its own state, so nothing was sent.'
    );
  });
});

describe('a wallet on a Ledger alone', () => {
  beforeEach(() => {
    browser = browserStorage({ local: { [ROOT]: storedLedgerRoot() } });
    vi.stubGlobal('chrome', { storage: browser.chromeStorage });
  });

  it('is never locked and signs without a password', async () => {
    const { sign } = await openWindow('ledger', null);
    expect(await sign()).toBe('what the device signed');
  });

  // All Ledgers have one name (`walletIdOf`), so it is the account that tells them apart.
  it('asks the device for nothing once another Ledger is stored and the window missed it', async () => {
    const { sign, hasSignedHere } = await openWindow('ledger', null);
    browser.stopTelling();
    await browser.local.put({ [ROOT]: storedLedgerRoot({ fingerprint: '11223344' }) });
    await expect(sign()).rejects.toThrow(OTHER_OWNER);
    expectNothingSigned(hasSignedHere);
  });

  it('hands out nothing when another Ledger is stored while the device signs', async () => {
    const { sign } = await openWindow('ledger', null);
    browser.stopTelling();
    mocks.device.mockImplementation(async () => {
      await browser.local.put({ [ROOT]: storedLedgerRoot({ fingerprint: '11223344' }) });
      return 'what the device signed';
    });
    await expect(sign()).rejects.toThrow(
      'The wallet is on another account now, so nothing was sent. Start again.'
    );
  });
});
