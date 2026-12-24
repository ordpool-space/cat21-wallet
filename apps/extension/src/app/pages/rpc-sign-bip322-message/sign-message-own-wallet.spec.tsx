// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the hook that signs a site's message, the check of the stored wallet, the message format
 * Faked:  chrome.storage, the lock manager, the signer of the account, the way back to the site
 * Proves: a message is signed for the window's own wallet only, and a request that was not signed
 *         stays open and is answered once
 */
import '@tests/unit/jsdom-bytes';

import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { act, cleanup, renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const ID = 'cat21:wallet-generation';
const KEY = new Uint8Array(32).fill(1);
const PAYMENT = btc.p2wpkh(pubECDSA(KEY));

const mocks = vi.hoisted(() => ({
  sign: vi.fn<(psbt: Uint8Array) => Promise<unknown>>(),
  answer: vi.fn<(to: unknown, message: { error?: object; result?: object }) => Promise<void>>(),
  closeWindow: vi.fn<() => void>(),
  success: vi.fn<(message: string) => void>(),
  error: vi.fn<(message: string) => void>(),
}));
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow: mocks.closeWindow,
  createDelay: () => () => Promise.resolve(),
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@shared/messaging/send-message-to-originating-frame', () => ({
  sendMessageToOriginatingFrame: mocks.answer,
}));
vi.mock('@app/common/initial-search-params', () => ({
  initialSearchParams: new URLSearchParams({ requestId: 'a request', message: 'I am here' }),
}));
vi.mock('@app/common/hooks/use-default-request-search-params', () => ({
  useDefaultRequestParams: () => ({ origin: 'https://site.example', tabId: 1, documentId: 'd' }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({
  useToast: () => ({ success: mocks.success, error: mocks.error }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => ({
  useSignBitcoinTx: () => mocks.sign,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitPayer: () => () => ({ payment: PAYMENT }),
  useCurrentNativeSegwitAccount: () => ({}),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootPayer: () => () => ({
    payment: { tapInternalKey: new Uint8Array(32), address: PAYMENT.address },
  }),
  useCurrentTaprootAccount: () => ({}),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'mainnet' } } }),
}));

let browser: ReturnType<typeof browserStorage>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  browser = browserStorage({ local: { [ID]: 'one' } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  mocks.sign.mockImplementation(psbt => {
    const tx = btc.Transaction.fromPSBT(psbt, {
      allowUnknownInputs: true,
      allowUnknownOutputs: true,
    });
    tx.sign(KEY);
    return Promise.resolve(tx);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openRequest() {
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { useSignBip322Message } = await import('./use-sign-bip322-message');
  await openStoredWallet();
  const { result } = renderHook(() => useSignBip322Message());
  return {
    result,
    approve: () => act(() => result.current.onUserApproveBip322MessageSigningRequest()),
  };
}

it('hands the site the signature of the own wallet, once', async () => {
  const { approve } = await openRequest();
  await approve();
  expect(mocks.answer).toHaveBeenCalledTimes(1);
  expect(mocks.answer.mock.calls[0][1].result).toMatchObject({
    message: 'I am here',
    address: PAYMENT.address,
  });
  expect(mocks.closeWindow).toHaveBeenCalledTimes(1);
  expect(mocks.error).not.toHaveBeenCalled();
});

it('hands out nothing when the wallet changed while it was signed, and keeps the request', async () => {
  const { approve, result } = await openRequest();
  const signed = mocks.sign.getMockImplementation();
  mocks.sign.mockImplementation(async psbt => {
    await browser.local.put({ [ID]: 'two' });
    return signed?.(psbt);
  });
  await approve();
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(mocks.success).not.toHaveBeenCalled();
  expect(mocks.error.mock.calls).toEqual([
    ['Your wallet was changed in another window, so nothing was signed.'],
  ]);
  expect(mocks.closeWindow).not.toHaveBeenCalled();
  expect(result.current.isLoading).toBe(false);

  act(() => result.current.onUserRejectBip322MessageSigningRequest());
  expect(mocks.answer).toHaveBeenCalledTimes(1);
  expect(mocks.answer.mock.calls[0][1]).toHaveProperty('error');
  expect(mocks.closeWindow).toHaveBeenCalledTimes(1);
});

it('says why the signer signed nothing, and keeps the request', async () => {
  mocks.sign.mockRejectedValue(new Error('The signer says why'));
  const { approve } = await openRequest();
  await approve();
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(mocks.error.mock.calls).toEqual([['The signer says why']]);
  expect(mocks.closeWindow).not.toHaveBeenCalled();
});
