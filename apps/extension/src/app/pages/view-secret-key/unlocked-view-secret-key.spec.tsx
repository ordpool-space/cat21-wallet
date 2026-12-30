// @vitest-environment jsdom
/**
 * @test-kind component
 * Real:   the page of the unlocked Secret Key with its text and its words
 * Faked:  the stored Secret Key, the look at the lock, the router
 * Proves: the text beside the words is right for a Secret Key of 12 and of 24 words
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UnlockedViewSecretKey } from './unlocked-view-secret-key';

const stored = vi.hoisted(() => ({ words: '' }));
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useActiveWalletSecretKey: () => stored.words,
}));
vi.mock('@app/common/after-other-window', () => ({
  hideStoredKeyIfLocked: () => Promise.resolve(),
  mayShowStoredKey: () => Promise.resolve(true),
}));
vi.mock('@app/common/phrase-on-screen', () => ({ usePhraseOnScreen: () => undefined }));
vi.mock('@app/components/layout/headers/header-back-button', () => ({
  HeaderBackButton: () => null,
}));

afterEach(cleanup);

/** Reference vectors of BIP39. */
const phrases = {
  12: `${'abandon '.repeat(11)}about`,
  24: `${'abandon '.repeat(23)}art`,
};

describe('the page of the Secret Key', () => {
  it.each([12, 24] as const)('says the same of %i words, and shows them all', async count => {
    stored.words = phrases[count];
    render(<UnlockedViewSecretKey />);
    const text = screen.getByText(/are your Secret Key/u).textContent;
    // The browser shows a line break of the source as one space.
    expect(text?.replace(/\s+/gu, ' ')).toBe(
      'These words are your Secret Key. They create your account, and you sign in on different devices with them. Make sure to save these somewhere safe. If you lose these words, you lose your account.'
    );
    fireEvent.click(screen.getByTestId(SettingsSelectors.ShowSecretKeyBtn));
    await screen.findByText('Hide key');
    const words = screen.getAllByTestId(OnboardingSelectors.SecretKey);
    expect(words.map(({ textContent }) => textContent).join(' ')).toBe(phrases[count]);
  });
});
