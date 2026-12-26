// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the hooks that sign a Stacks transaction and message and that answer a Stacks sign-in, the check of
 *         the stored wallet and its unlock
 * Faked:  chrome.storage, the lock manager, the account, the makers of the signatures, the way back to the site
 * Proves: a site gets no Stacks signature of a wallet that is locked or was locked meanwhile
 */
import '@tests/unit/jsdom-bytes';

import { deserializeTransaction, makeUnsignedSTXTokenTransfer } from '@stacks/transactions';
import { act, cleanup, renderHook } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ID = 'walletUnlockId';
const mocks = vi.hoisted(() => ({
  /** Runs as the signature is made. */
  whileSigning: () => undefined,
  signed: vi.fn<() => void>(),
  toSite: vi.fn<(signature: unknown) => void>(),
  error: vi.fn<(message: string) => void>(),
}));
const account = {
  type: 'software',
  stxPrivateKey: `${'01'.repeat(32)}01`,
};
function sign<T>(signature: T) {
  mocks.signed();
  mocks.whileSigning();
  return signature;
}
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  createDelay: () => () => Promise.resolve(),
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@shared/crypto/sign-message', () => ({ signMessage: () => sign('a signature') }));
vi.mock('@stacks/wallet-sdk', () => ({
  makeAuthResponse: () => Promise.resolve(sign('an answer')),
}));
vi.mock('@shared/actions/finalize-auth-response', () => ({
  finalizeAuthResponse: ({ authResponse }: { authResponse: unknown }) => mocks.toSite(authResponse),
}));
vi.mock('react-redux', async importOriginal => ({
  ...(await importOriginal<object>()),
  useSelector: () => ({ fingerprint: 'aabbccdd', accountIndex: 0 }),
}));
vi.mock('@app/store', () => ({ store: { getState: () => ({}) } }));
vi.mock('@app/common/made-for', () => ({
  useSignedFor: () => ({
    accountId: 'aabbccdd:0',
    isAccountNamedByRequest: false,
    networkId: 'mainnet',
    isNetworkNamedBySite: false,
  }),
}));
vi.mock('@app/common/use-wallet-type', () => ({
  useWalletType: () => ({
    walletType: 'software',
    whenWallet: ({ software }: { software: unknown }) => software,
  }),
}));
vi.mock('@app/common/hooks/auth/use-auth-request-params', () => ({
  useAuthRequestParams: () => ({ origin: 'https://site.example', tabId: 7, documentId: 'd' }),
}));
vi.mock('@app/common/hooks/auth/use-onboarding-state', () => ({
  useOnboardingState: () => ({
    authRequest: 'a request',
    decodedAuthRequest: { public_keys: ['02'], scopes: [] },
  }),
}));
vi.mock('@app/common/hooks/use-key-actions', () => ({
  useKeyActions: () => ({ switchAccount: () => undefined }),
}));
vi.mock('@app/common/authentication/use-legacy-auth-bitcoin-addresses', () => ({
  useGetLegacyAuthBitcoinAddresses: () => () => ({}),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({ error: mocks.error }) }));
vi.mock('@app/features/ledger/hooks/use-ledger-navigate', () => ({
  useLedgerNavigate: () => ({}),
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.selectors', () => ({
  selectStacksAccountById: () => account,
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useCurrentStacksAccount: () => account,
  useCurrentStacksAccountAddress: () => '',
}));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useActiveWalletSecretKey: () => 'words',
}));
vi.mock('@app/store/networks/networks.selectors', () => ({ useCurrentNetworkId: () => 'mainnet' }));
vi.mock('@app/store/networks/networks.hooks', () => ({}));
vi.mock('@app/query/stacks/nonce/account-nonces.hooks', () => ({}));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({
  selectCurrentAccount: () => undefined,
}));

let browser: ReturnType<typeof browserStorage>;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.whileSigning = () => undefined;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  browser = browserStorage({
    local: { 'persist:root': storedRoot() },
    session: { [ID]: 'this unlock' },
  });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { keepUnlockId } = await import('@app/store/unlock-id');
  await openStoredWallet();
  keepUnlockId('this unlock');
  browser.stopTelling();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** What each request hands to the site, when it is approved. */
const requests: Record<string, () => Promise<void>> = {
  async 'a transaction'() {
    const { useSignStacksTransaction } = await import('./transaction.hooks');
    const { result } = renderHook(() => useSignStacksTransaction());
    const unsigned = await makeUnsignedSTXTokenTransfer({
      recipient: 'SP000000000000000000002Q6VF78',
      amount: 1n,
      fee: 1n,
      nonce: 0n,
      publicKey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    });
    const signed = await result.current(deserializeTransaction(unsigned.serialize()));
    mocks.toSite(signed);
  },
  async 'a message'() {
    const { useSignStacksMessage } = await import(
      '@app/features/stacks-message-signer/use-sign-stacks-message'
    );
    const { result } = renderHook(() =>
      useSignStacksMessage({
        onSignMessageCompleted: mocks.toSite,
        onSignMessageCancelled: () => undefined,
      })
    );
    await act(async () => {
      await result.current.signMessage({ messageType: 'utf8', message: 'I am here' });
    });
  },
  async 'a sign-in'() {
    const { useFinishAuthRequest } = await import(
      '@app/common/authentication/use-finish-auth-request'
    );
    const { result } = renderHook(() => useFinishAuthRequest());
    await result.current(0);
  },
};

describe.each(Object.entries(requests))('%s for Stacks', (what, approve) => {
  it('goes to the site from an open wallet', async () => {
    await approve();
    expect(mocks.toSite).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['is locked', undefined],
    ['was locked and unlocked again', 'the next unlock'],
  ])('is not signed once the wallet %s', async (_, unlockId) => {
    await browser.session.put({ [ID]: unlockId });
    await approve().catch(() => undefined);
    expect(mocks.signed).not.toHaveBeenCalled();
    expect(mocks.toSite).not.toHaveBeenCalled();
  });

  it('is dropped when the wallet is locked as it is signed', async () => {
    const { get } = browser.chromeStorage.session;
    let looks = 0;
    browser.chromeStorage.session.get = async (...parts: Parameters<typeof get>) => {
      looks += 1;
      if (looks === 2) await browser.session.put({ [ID]: 'the next unlock' });
      return get(...parts);
    };
    await approve().catch(() => undefined);
    expect(looks).toBe(2);
    expect(mocks.toSite).not.toHaveBeenCalled();
    expect(mocks.signed).toHaveBeenCalledTimes(what === 'a transaction' ? 0 : 1);
  });
});
