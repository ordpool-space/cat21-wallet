// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the signing hook of a window, its check of the stored wallet, its record of signatures
 * Faked:  chrome.storage with its events, the lock manager, the keys and the device
 * Proves: a window signs, and hands out what a device signed, only for the wallet it was opened with
 */
import '@tests/unit/jsdom-bytes';

import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ID = 'cat21:wallet-generation';
const PAYMENT = btc.p2wpkh(pubECDSA(new Uint8Array(32).fill(1)));
const CHANGED = 'Your wallet was changed in another window, so nothing was signed.';
const UNREADABLE = 'The wallet could not read its own state, so nothing was signed. Try again.';

const mocks = vi.hoisted(() => ({
  type: 'software',
  sign: vi.fn<() => void>(),
  device: vi.fn<() => Promise<unknown>>(),
  toDevice: vi.fn<() => void>(),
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
}));
vi.mock('../../account', () => ({ useCurrentAccountId: () => ({ accountIndex: 0 }) }));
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
  browser = browserStorage({ local: { [ID]: 'one' } });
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
    else await browser.chromeStorage.local.remove(ID);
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
