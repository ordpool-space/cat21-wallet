// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the signing hook of a window, its check of the stored wallet, its record of signatures
 * Faked:  chrome.storage with its events, the lock manager, the keys and the device
 * Proves: a window signs, and hands out what a device signed, only for the wallet it was opened
 *         with, and signs only for the account and the network that are set
 */
import '@tests/unit/jsdom-bytes';

import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ID = 'cat21:wallet-generation';
const PAYMENT = btc.p2wpkh(pubECDSA(new Uint8Array(32).fill(1)));
const CHANGED = 'Your wallet was changed in another window, so nothing was signed.';
const UNREADABLE = 'The wallet could not read its own state, so nothing was signed. Try again.';
const OTHER_OWNER =
  'The wallet is on another account or network now, so nothing was signed this time. Start again.';
const ROOT = 'persist:root';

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
  browser = browserStorage({ local: { [ID]: 'one', [ROOT]: storedRoot() } });
  vi.stubGlobal('chrome', { storage: browser.chromeStorage });
});
afterEach(() => vi.unstubAllGlobals());

async function openWindow(type: string) {
  mocks.type = type;
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { useSignBitcoinTx } = await import('./bitcoin.hooks');
  const { hasSignedHere } = await import('@app/store/unlock-id');
  await openStoredWallet();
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
  it('it signs for its own', async () => {
    const { sign, hasSignedHere } = await openWindow(type);
    await sign();
    expect(type === 'ledger' ? mocks.toDevice : mocks.sign).toHaveBeenCalledTimes(1);
    expect(hasSignedHere()).toBe(true);
  });

  it.each([
    ['another one is stored', { [ID]: 'two' }, true],
    ['another one is stored and it did not hear of it', { [ID]: 'two' }, false],
    ['none is stored', null, true],
    ['none is stored and it did not hear of it', null, false],
  ])('it signs nothing once %s', async (_, next, isHeard) => {
    const { sign, hasSignedHere } = await openWindow(type);
    if (!isHeard) browser.stopTelling();
    if (next) await browser.local.put(next);
    else await browser.chromeStorage.local.remove([ID, ROOT]);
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
  ['text', 'no state'],
  ['a wallet without its accounts', { ...storedRoot(), active: undefined }],
])('it signs nothing when what is stored is %s', async (_, root) => {
  const { sign, hasSignedHere } = await openWindow('software');
  await browser.local.put({ [ROOT]: root });
  await expect(sign()).rejects.toThrow(UNREADABLE);
  expectNothingSigned(hasSignedHere);
});

it.each(['software', 'ledger'])(
  'it signs nothing with a %s wallet whose id the storage does not take, and again once it does',
  async type => {
    await browser.chromeStorage.local.remove(ID);
    browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
    const { sign, hasSignedHere } = await openWindow(type);
    await expect(sign()).rejects.toThrow(
      'The wallet could not save to its storage, so nothing was signed. Restart the browser and try again.'
    );
    expectNothingSigned(hasSignedHere);
    browser.local.before.delete('set');
    await sign();
    expect(hasSignedHere()).toBe(true);
  }
);

it('hands out nothing a device signed when the wallet changed meanwhile', async () => {
  const { sign } = await openWindow('ledger');
  browser.stopTelling();
  mocks.device.mockImplementation(async () => {
    await browser.local.put({ [ID]: 'two' });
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
