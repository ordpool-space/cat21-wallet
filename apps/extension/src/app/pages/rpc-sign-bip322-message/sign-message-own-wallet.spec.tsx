// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the hook that signs a site's message, the check of the stored wallet, the message format
 * Faked:  chrome.storage, the lock manager, the signer of the account, the way back to the site
 * Proves: a message is signed for the window's own wallet, account and network only, and a request that was not signed
 *         stays open and is answered once
 */
import '@tests/unit/jsdom-bytes';

import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { act, cleanup, renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const ID = 'cat21:wallet-generation';
const ROOT = 'persist:root';
const otherAccountText =
  'The wallet is on another account now, so the website got no signature. Start the request again from the site.';
const KEY = new Uint8Array(32).fill(1);
const PAYMENT = btc.p2wpkh(pubECDSA(KEY));

const mocks = vi.hoisted(() => ({
  isAccountNamedByRequest: false,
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
vi.mock('@app/common/made-for', () => ({
  useSignedFor: () => ({
    accountId: 'aabbccdd:0',
    isAccountNamedByRequest: mocks.isAccountNamedByRequest,
    networkId: 'mainnet',
    isNetworkNamedBySite: false,
  }),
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
  mocks.isAccountNamedByRequest = false;
  browser = browserStorage({ local: { [ID]: 'one', [ROOT]: storedRoot() } });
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
    ['Your wallet was changed in another window, so the website got no signature.'],
  ]);
  expect(mocks.closeWindow).not.toHaveBeenCalled();
  expect(result.current.isLoading).toBe(false);

  act(() => result.current.onUserRejectBip322MessageSigningRequest());
  expect(mocks.answer).toHaveBeenCalledTimes(1);
  expect(mocks.answer.mock.calls[0][1]).toHaveProperty('error');
  expect(mocks.closeWindow).toHaveBeenCalledTimes(1);
});

it.each([
  [
    'the wallet changed',
    () => browser.local.put({ [ID]: 'two' }),
    'Your wallet was changed in another window, so the website got no signature.',
  ],
  [
    'the stored wallet cannot be read',
    () => {
      browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
      return Promise.resolve();
    },
    'The wallet could not read its own state, so the website got no signature.',
  ],
  [
    'the stored state is damaged',
    () => browser.local.put({ [ROOT]: { ...storedRoot(), wallets: null } }),
    'The wallet could not read its own state, so the website got no signature.',
  ],
  [
    'the wallet is on another account',
    () => browser.local.put({ [ROOT]: storedRoot({ accountIndex: 1 }) }),
    otherAccountText,
  ],
  [
    'the wallet is on another network',
    () => browser.local.put({ [ROOT]: storedRoot({ networkId: 'testnet4' }) }),
    'The wallet is on another network now, so the website got no signature. Start the request again from the site.',
  ],
])('drops a finished signature everywhere once %s', async (_label, change, sentence) => {
  const { logger } = await import('@shared/logger');
  const logged = (['debug', 'info', 'warn', 'error'] as const).map(level =>
    vi.spyOn(logger, level).mockImplementation(() => undefined)
  );
  const { approve } = await openRequest();
  await approve();
  const { signature } = Object(mocks.answer.mock.calls[0][1].result);
  expect(signature).toMatch(/^[A-Za-z0-9+/]{80,}=*$/u);
  mocks.answer.mockClear();
  mocks.closeWindow.mockClear();

  // The same message has the same signature.
  const sign = mocks.sign.getMockImplementation();
  mocks.sign.mockImplementation(async psbt => {
    const signed = await sign?.(psbt);
    await change();
    return signed;
  });
  await approve();
  expect(mocks.error.mock.calls).toEqual([[sentence]]);
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(mocks.closeWindow).not.toHaveBeenCalled();
  const kept = [browser.local.all(), browser.session.all(), browser.local.writes];
  const said = logged.flatMap(({ mock }) => mock.calls);
  expect(said.length).toBeGreaterThan(0);
  expect(JSON.stringify([kept, said])).not.toContain(signature);
});

it.each([
  ['goes out while the wallet has it', { accountIndex: 1 }, []],
  ['is dropped once it is gone', { fingerprint: '00112233' }, [[otherAccountText]]],
])('a signature of the account the site named %s', async (_label, now, told) => {
  mocks.isAccountNamedByRequest = true;
  const sign = mocks.sign.getMockImplementation();
  mocks.sign.mockImplementation(async psbt => {
    const signed = await sign?.(psbt);
    await browser.local.put({ [ROOT]: storedRoot(now) });
    return signed;
  });
  const { approve } = await openRequest();
  await approve();
  expect(mocks.error.mock.calls).toEqual(told);
  expect(mocks.answer).toHaveBeenCalledTimes(told.length === 0 ? 1 : 0);
});

it('signs no message while the storage does not take the id of the wallet, and one once it does', async () => {
  const root = storedRoot();
  browser = browserStorage({ local: { 'persist:root': root } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  browser.local.before.set('set', () => Promise.reject(new Error('QUOTA_BYTES')));
  const { approve } = await openRequest();
  const { assertSigningOwnWallet } = await import('@app/common/assert-signing-own-wallet');
  const sign = mocks.sign.getMockImplementation();
  const signedPsbts = vi.fn<(psbt: Uint8Array) => void>();
  // The check every signature of the account passes first.
  mocks.sign.mockImplementation(async psbt => {
    await assertSigningOwnWallet({
      accountId: 'aabbccdd:0',
      isAccountNamedByRequest: false,
      networkId: 'mainnet',
      isNetworkNamedBySite: false,
    });
    signedPsbts(psbt);
    return sign?.(psbt);
  });
  await approve();
  expect(mocks.error.mock.calls).toEqual([
    [
      'The wallet could not save to its storage, so nothing was signed. Restart the browser and try again.',
    ],
  ]);
  expect(signedPsbts).not.toHaveBeenCalled();
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(mocks.closeWindow).not.toHaveBeenCalled();

  browser.local.before.delete('set');
  await approve();
  expect(mocks.answer).toHaveBeenCalledTimes(1);
  expect(mocks.answer.mock.calls[0][1]).toHaveProperty('result');
});

it('says why the signer signed nothing, and keeps the request', async () => {
  mocks.sign.mockRejectedValue(new Error('The signer says why'));
  const { approve } = await openRequest();
  await approve();
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(mocks.error.mock.calls).toEqual([['The signer says why']]);
  expect(mocks.closeWindow).not.toHaveBeenCalled();
});
