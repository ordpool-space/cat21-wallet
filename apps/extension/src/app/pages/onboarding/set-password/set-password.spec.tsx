// @vitest-environment jsdom
/**
 * @test-kind component
 * Real:   the page that sets the password, its form, its texts, the Secret Key it shows
 * Faked:  the key action that stores the wallet, the way to the next page, the store's selectors
 * Proves: a wallet that was not stored is told, and its Secret Key can still be written down
 */
import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';
import { CopyInTheWayError } from '@shared/storage/beside-stored-wallet';
import { StoredWalletError } from '@shared/storage/wallet-of-window';

import { keepBackedUp } from '@app/common/backed-up-key';
import { phraseOnScreen } from '@app/common/phrase-on-screen';
import {
  forgetPhraseToRestore,
  keepPhraseToRestore,
  phraseToRestore,
} from '@app/common/phrase-to-restore';

import { SetPasswordPage } from './set-password';

const PHRASE =
  'abandon ability able about above absent absorb abstract absurd abuse access accident';
const OTHER_PHRASE =
  'gravity machine north sort system female filter attitude volume fold club stay';

interface SignIn {
  request?: object;
  accounts: object[];
}
const mocks = vi.hoisted(() => {
  const site: SignIn = { accounts: [] };
  return {
    setPassword: vi.fn<(password: string) => Promise<void>>(),
    navigate: vi.fn<(to: string, options?: object) => void>(),
    secretKey: { current: '' },
    finishSignIn: vi.fn<(accountIndex: number) => Promise<void>>(),
    site,
  };
});
vi.mock('react-router', async importOriginal => ({
  ...(await importOriginal<object>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@app/common/hooks/use-key-actions', () => ({
  useKeyActions: () => ({ setPassword: mocks.setPassword }),
}));
vi.mock('@app/common/authentication/use-finish-auth-request', () => ({
  useFinishAuthRequest: () => mocks.finishSignIn,
}));
vi.mock('@app/common/hooks/auth/use-onboarding-state', () => ({
  useOnboardingState: () => ({ decodedAuthRequest: mocks.site.request }),
}));
vi.mock('@app/common/theme-provider', () => ({ useThemeSwitcher: () => ({ theme: 'light' }) }));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useStacksAccounts: () => mocks.site.accounts,
}));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useActiveWalletSecretKey: () => mocks.secretKey.current || null,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.secretKey.current = PHRASE;
  mocks.finishSignIn.mockResolvedValue();
  mocks.site.request = undefined;
  mocks.site.accounts = [];
  keepBackedUp(PHRASE);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '#');
  forgetPhraseToRestore();
});

function continueButton() {
  return screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
}

async function setPassword() {
  render(<SetPasswordPage />, { wrapper: MemoryRouter });
  fireEvent.change(screen.getByTestId(OnboardingSelectors.NewPasswordInput), {
    target: { value: 'a long enough passphrase with 9 Words!' },
  });
  // The button is free before the password is judged.
  await screen.findByText('Strong');
  await waitFor(() => expect(continueButton().disabled).toBe(false));
  fireEvent.click(continueButton());
  await waitFor(() => expect(mocks.setPassword).toHaveBeenCalledTimes(1));
}

it('goes on once the wallet is stored', async () => {
  mocks.setPassword.mockResolvedValue();
  await setPassword();
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith(RouteUrls.Home, {
      replace: true,
      state: { fromOnboarding: true },
    })
  );
});

describe('a site that asked to sign in', () => {
  // The window shows the page itself, the home page, or one that was opened from there.
  const paths = [RouteUrls.SetPassword, RouteUrls.Home, RouteUrls.ViewSecretKey];

  it.each(paths)('is answered for the only account, and no page is opened: %s', async path => {
    mocks.site.request = {};
    mocks.site.accounts = [{}];
    window.history.replaceState(null, '', `#${path}`);
    mocks.setPassword.mockResolvedValue();
    await setPassword();
    await waitFor(() => expect(mocks.finishSignIn).toHaveBeenCalledTimes(1));
    expect(mocks.finishSignIn).toHaveBeenCalledWith(0);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it.each(paths)('leads to the choice between several accounts: %s', async path => {
    mocks.site.request = {};
    mocks.site.accounts = [{}, {}];
    window.history.replaceState(null, '', `#${path}`);
    mocks.setPassword.mockResolvedValue();
    await setPassword();
    await waitFor(() => expect(mocks.navigate.mock.calls).toEqual([[RouteUrls.ChooseAccount]]));
    expect(mocks.finishSignIn).not.toHaveBeenCalled();
  });
});

describe('a wallet that was not stored', () => {
  it.each([
    [
      'unreadable' as const,
      'The wallet could not be saved. Write down your Secret Key before you close this window.',
    ],
    [
      'unknown' as const,
      'This browser did not confirm that your wallet was saved. Make sure you have your Secret Key written down, then close the browser completely and open it again.',
    ],
  ])('leaves its Secret Key on the page and takes no other try: %s', async (refusal, text) => {
    mocks.setPassword.mockRejectedValue(new StoredWalletError(refusal));
    await setPassword();
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect(screen.getAllByTestId(OnboardingSelectors.SecretKey)).toHaveLength(12);
    expect(screen.queryByText('abandon')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show key' }));
    for (const word of PHRASE.split(' ')) expect(screen.getByText(word)).toBeTruthy();
    expect(mocks.setPassword).toHaveBeenCalledTimes(1);
    expect(continueButton().disabled).toBe(true);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(phraseOnScreen()).toBe('unsaved');
  });

  it.each(['made here', 'entered'])(
    'leads to words %s when another window changed the wallet',
    async how => {
      if (how === 'entered') {
        mocks.secretKey.current = '';
        keepPhraseToRestore({ secretKey: PHRASE, replacedId: 'one', isSameWallet: false });
      }
      mocks.setPassword.mockRejectedValue(new StoredWalletError('changed'));
      await setPassword();
      expect((await screen.findByRole('alert')).textContent).toBe(
        'Your wallet was changed in another window. This Secret Key was not saved in this browser. Write it down now, this window may be the only place that shows it.'
      );
      expect(screen.queryByTestId(OnboardingSelectors.SecretKey)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Show Secret Key' }));
      expect(
        screen.getAllByTestId(OnboardingSelectors.SecretKey).map(({ textContent }) => textContent)
      ).toEqual(PHRASE.split(' '));
      expect(mocks.setPassword).toHaveBeenCalledTimes(1);
      expect(continueButton().disabled).toBe(true);
      expect(mocks.navigate).not.toHaveBeenCalled();
      expect(phraseOnScreen()).toBe('unsaved');
    }
  );

  it.each([
    ['changed' as const, 'Show Secret Key'],
    ['unreadable' as const, 'Show key'],
  ])(
    'shows the words the page opened with, also when the window has others by then: %s',
    async (refusal, show) => {
      mocks.setPassword.mockImplementation(() => {
        mocks.secretKey.current = OTHER_PHRASE;
        return Promise.reject(new StoredWalletError(refusal));
      });
      await setPassword();
      fireEvent.click(await screen.findByRole('button', { name: show }));
      expect(
        screen.getAllByTestId(OnboardingSelectors.SecretKey).map(({ textContent }) => textContent)
      ).toEqual(PHRASE.split(' '));
    }
  );

  it.each([
    ['changed' as const, 'Show Secret Key'],
    ['unreadable' as const, 'Show key'],
  ])(
    'the words count as unsaved while the page shows them, also when the window has none by then: %s',
    async (refusal, show) => {
      mocks.setPassword.mockImplementation(() => {
        mocks.secretKey.current = '';
        return Promise.reject(new StoredWalletError(refusal));
      });
      await setPassword();
      fireEvent.click(await screen.findByRole('button', { name: show }));
      expect(
        screen.getAllByTestId(OnboardingSelectors.SecretKey).map(({ textContent }) => textContent)
      ).toEqual(PHRASE.split(' '));
      expect(phraseOnScreen()).toBe('unsaved');
    }
  );

  it.each([
    [
      true,
      "Your password was not changed, because the wallet's safety copy could not be updated. Close the browser completely, open it again and try once more.",
    ],
    [
      false,
      'Your wallet was not replaced, because its safety copy could not be updated. Close the browser completely, open it again and try once more.',
    ],
  ])(
    'says that the stored one is as it was when its copy was in the way; the same words: %s',
    async (isSameWallet, text) => {
      mocks.secretKey.current = '';
      keepPhraseToRestore({ secretKey: PHRASE, replacedId: 'one', isSameWallet });
      mocks.setPassword.mockRejectedValue(new CopyInTheWayError());
      await setPassword();
      expect((await screen.findByRole('alert')).textContent).toBe(text);
      expect(mocks.navigate).not.toHaveBeenCalled();
    }
  );

  it('can be tried again when nothing was written', async () => {
    mocks.setPassword.mockRejectedValueOnce(new StoredWalletError('silent'));
    await setPassword();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The wallet could not be saved. Write down your Secret Key before you close this window, then try again.'
    );
    expect(screen.getAllByTestId(OnboardingSelectors.SecretKey)).toHaveLength(12);
    fireEvent.click(screen.getByRole('button', { name: 'Show key' }));
    expect(screen.getByText('abandon')).toBeTruthy();
    await waitFor(() => expect(continueButton().disabled).toBe(false));
    const stored = Promise.withResolvers<void>();
    mocks.setPassword.mockReturnValue(stored.promise);
    fireEvent.click(continueButton());
    await waitFor(() => expect(mocks.setPassword).toHaveBeenCalledTimes(2));
    expect(screen.getByText('abandon')).toBeTruthy();
    stored.resolve();
    await waitFor(() => expect(screen.queryByTestId(OnboardingSelectors.SecretKey)).toBeNull());
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['unknown' as const, 'unreadable' as const])(
    'shows no Secret Key that the person typed while the window can say no more: %s',
    async refusal => {
      mocks.secretKey.current = '';
      keepPhraseToRestore({ secretKey: PHRASE, replacedId: 'one', isSameWallet: false });
      mocks.setPassword.mockRejectedValue(new StoredWalletError(refusal));
      await setPassword();
      const told = (await screen.findByRole('alert')).textContent;
      expect(told).not.toContain('Write it down now');
      expect(screen.queryByRole('button', { name: 'Show Secret Key' })).toBeNull();
      expect(screen.queryByTestId(OnboardingSelectors.SecretKey)).toBeNull();
    }
  );
});

it('forgets a typed Secret Key with the page', () => {
  mocks.secretKey.current = '';
  keepPhraseToRestore({ secretKey: PHRASE, replacedId: 'one', isSameWallet: false });
  const { unmount } = render(<SetPasswordPage />, { wrapper: MemoryRouter });
  expect(phraseToRestore()).not.toBeNull();
  expect(phraseOnScreen()).toBe('unsaved');
  unmount();
  expect(phraseToRestore()).toBeNull();
  expect(phraseOnScreen()).toBeNull();
});
