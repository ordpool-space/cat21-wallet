// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the page that takes a Secret Key, the comparison with the stored wallet, its confirmation
 * Faked:  chrome.storage, the lock manager, the store's dispatch, the way to the next page
 * Proves: when a person is asked before a stored wallet makes way, and that nothing goes before
 */
import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';
import { walletIdOf } from '@shared/storage/wallet-of-window';

const ROOT = 'persist:root';
const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const FINGERPRINT = '73c5da0a';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn<(action: { type: string }) => void>(),
  navigate: vi.fn<(to: string) => void>(),
  /** What the window shows. */
  shown: vi.fn<() => unknown>(),
}));
vi.mock('react-router', async importOriginal => ({
  ...(await importOriginal<object>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock('@leather.io/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  delay: () => Promise.resolve(),
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@app/store', () => ({
  store: { getState: mocks.shown },
  useAppDispatch: () => mocks.dispatch,
}));
vi.mock('@app/store/ui/ui.hooks', () => ({
  useLoading: () => ({
    isLoading: false,
    setIsLoading: () => undefined,
    setIsIdle: () => undefined,
  }),
}));

function softwareWallet(id: string) {
  return {
    softwareKeys: {
      ids: [id],
      entities: { [id]: { id, type: 'software', encryptedSecretKey: id } },
    },
    wallets: { ids: [id], entities: { [id]: { fingerprint: id, type: 'software' } } },
  };
}
const ledgerWallet = {
  softwareKeys: { ids: [], entities: {} },
  wallets: { ids: [FINGERPRINT], entities: { [FINGERPRINT]: { type: 'ledger' } } },
};

let browser: ReturnType<typeof browserStorage>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function enterPhrase(root: unknown, { canReplace = true, shown = root } = {}) {
  browser = browserStorage({ local: root === undefined ? {} : { [ROOT]: root } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  const { phraseToRestore } = await import('@app/common/phrase-to-restore');
  const { ConfirmOtherWallet } = await import('../confirm-other-wallet');
  const { useSignIn } = await import('./use-sign-in');
  mocks.shown.mockReturnValue(shown);
  function Page() {
    const { submitMnemonicForm, otherWallet, error } = useSignIn(canReplace);
    if (otherWallet) {
      return (
        <ConfirmOtherWallet
          is={otherWallet.is}
          onGoOn={otherWallet.goOn}
          onKeep={() => mocks.navigate(RouteUrls.Home)}
        />
      );
    }
    return (
      <>
        <button onClick={() => void submitMnemonicForm(PHRASE)}>Continue</button>
        <p role="status">{error}</p>
      </>
    );
  }
  render(<Page />, { wrapper: MemoryRouter });
  fireEvent.click(screen.getByText('Continue'));
  await waitFor(() => {
    const isAnswered =
      mocks.navigate.mock.calls.length > 0 ||
      screen.queryByText('Remove and restore') !== null ||
      screen.queryByRole('status')?.textContent !== '';
    expect(isAnswered).toBe(true);
  });
  if (root !== undefined) expect(browser.local.all()).toEqual({ [ROOT]: root });
  return { phraseToRestore };
}

describe('"Forgot password?"', () => {
  it('goes on without a question for the Secret Key of the stored wallet', async () => {
    const root = softwareWallet(FINGERPRINT);
    const { phraseToRestore } = await enterPhrase(root);
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.SetPassword);
    expect(phraseToRestore()).toEqual({
      secretKey: PHRASE,
      replacedId: walletIdOf(root),
      isSameWallet: true,
    });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ['another wallet', softwareWallet('e87a850b'), 'belongs to a different wallet'],
    ['a Ledger alone', ledgerWallet, 'may belong to a different wallet'],
    ['an older layout', { keys: { ids: ['default'], entities: {} } }, 'may belong to a different'],
    ['a key without a fingerprint', softwareWallet('00000000'), 'may belong to a different'],
  ])('asks first when what is stored is %s', async (_, root, text) => {
    const { phraseToRestore } = await enterPhrase(root);
    expect(screen.getByText(new RegExp(text, 'u'))).toBeTruthy();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(phraseToRestore()).toBeNull();
    const goOn = screen.getByRole<HTMLButtonElement>('button', { name: 'Remove and restore' });
    const [first, second] = screen.getAllByRole('checkbox');
    expect(goOn.disabled).toBe(true);
    fireEvent.click(first);
    expect(goOn.disabled).toBe(true);
    fireEvent.click(second);
    fireEvent.click(goOn);
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.SetPassword);
    expect(phraseToRestore()).toEqual({
      secretKey: PHRASE,
      replacedId: walletIdOf(root),
      isSameWallet: false,
    });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('keeps the stored wallet when the person says so', async () => {
    const { phraseToRestore } = await enterPhrase(softwareWallet('e87a850b'));
    fireEvent.click(screen.getByRole('button', { name: 'Keep the stored wallet' }));
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.Home);
    expect(phraseToRestore()).toBeNull();
  });

  it('asks about the stored wallet in a window that shows another one', async () => {
    const root = softwareWallet('e87a850b');
    const { phraseToRestore } = await enterPhrase(root, { shown: softwareWallet(FINGERPRINT) });
    expect(screen.getByText(/belongs to a different wallet/u)).toBeTruthy();
    for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Remove and restore' }));
    expect(phraseToRestore()?.replacedId).toBe(walletIdOf(root));
  });

  it('takes nothing over from a window that shows another wallet than the stored one', async () => {
    const root = softwareWallet(FINGERPRINT);
    const { phraseToRestore } = await enterPhrase(root, { shown: softwareWallet('e87a850b') });
    expect(phraseToRestore()).toEqual({
      secretKey: PHRASE,
      replacedId: walletIdOf(root),
      isSameWallet: false,
    });
  });
});

describe('"Use existing key"', () => {
  it('goes on when no wallet is stored', async () => {
    const { phraseToRestore } = await enterPhrase(undefined, { canReplace: false });
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.SetPassword);
    expect(phraseToRestore()).toBeNull();
    expect(mocks.dispatch.mock.calls.map(([{ type }]) => type)).toEqual([
      'inMemoryKey/forgetWalletKeys',
      'inMemoryKey/generateWalletKey',
    ]);
  });

  it('leaves a stored wallet, the same one too', async () => {
    await enterPhrase(softwareWallet(FINGERPRINT), { canReplace: false });
    expect(screen.getByRole('status').textContent).toBe(
      'A wallet is already stored in this browser.'
    );
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
});
