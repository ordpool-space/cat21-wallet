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
vi.mock('@app/store', () => ({ useAppDispatch: () => mocks.dispatch }));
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
      entities: { [id]: { id, type: 'software', encryptedSecretKey: `the key of ${id}` } },
      salt: 'its salt',
    },
    wallets: { ids: [id], entities: { [id]: { fingerprint: id, type: 'software' } } },
  };
}
const olderWallet = {
  keys: {
    ids: ['default'],
    entities: { default: { type: 'software', encryptedSecretKey: 'the key', salt: 'its salt' } },
  },
};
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

async function enterPhrase(
  root: unknown,
  { canReplace = true, storedMeanwhile }: { canReplace?: boolean; storedMeanwhile?: unknown } = {}
) {
  browser = browserStorage({ local: root === undefined ? {} : { [ROOT]: root } });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  const { openStoredWallet } = await import('@shared/storage/wallet-of-window');
  const { phraseToRestore } = await import('@app/common/phrase-to-restore');
  const { ConfirmOtherWallet } = await import('../confirm-other-wallet');
  const { useSignIn } = await import('./use-sign-in');
  await openStoredWallet();
  if (storedMeanwhile) await browser.local.put({ [ROOT]: storedMeanwhile });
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
  const before = { [ROOT]: storedMeanwhile ?? root };
  if (root !== undefined) expect(browser.local.all()).toEqual(before);
  return { phraseToRestore };
}

describe('"Forgot password?"', () => {
  it('goes on without a question for the Secret Key of the stored wallet', async () => {
    const { phraseToRestore } = await enterPhrase(softwareWallet(FINGERPRINT));
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.SetPassword);
    expect(phraseToRestore()).toEqual({
      secretKey: PHRASE,
      replacedId: walletIdOf(softwareWallet(FINGERPRINT)),
      isSameWallet: true,
    });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ['another wallet', softwareWallet('e87a850b'), 'belongs to a different wallet'],
    ['a Ledger alone', ledgerWallet, 'may belong to a different wallet'],
    ['an older layout', olderWallet, 'may belong to a different'],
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

  it('stops in a window whose wallet is not the stored one any more', async () => {
    const root = softwareWallet(FINGERPRINT);
    const { phraseToRestore } = await enterPhrase(root, {
      storedMeanwhile: softwareWallet('e87a850b'),
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Your wallet was changed in another window.'
    );
    expect(phraseToRestore()).toBeNull();
  });

  it('takes nothing over from a window that shows another wallet than the stored one', async () => {
    // The words are those of the stored wallet, so they alone would need no question.
    const { phraseToRestore } = await enterPhrase(softwareWallet('e87a850b'), {
      storedMeanwhile: softwareWallet(FINGERPRINT),
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Your wallet was changed in another window.'
    );
    expect(phraseToRestore()).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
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
