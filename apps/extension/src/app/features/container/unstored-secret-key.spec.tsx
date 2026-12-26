// @vitest-environment jsdom
/**
 * @test-kind component
 * Real:   the way to the words, what is read of the stored wallet at that moment
 * Faked:  chrome.storage, the lock manager, the keys of the window
 * Proves: a person can write down words that are stored nowhere, and reads what fits then
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { phraseOnScreen } from '@app/common/phrase-on-screen';

import { UnstoredSecretKey } from './unstored-secret-key';

vi.mock('@app/common/after-other-window', () => ({ subscribeToLock: vi.fn() }));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({}));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({}));

const ROOT = 'persist:root';
const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const newWindowText = 'To use it, open the wallet in a new window and choose "Use existing key".';
const otherWalletText =
  "Another wallet may be stored in this browser, so this one can't be added here now. Keep this Secret Key safe. Do not remove the other wallet unless you have its Secret Key too.";

const { softwareKeys, ...others } = storedRoot();
const withoutKey = { ...others, softwareKeys: { ...softwareKeys, entities: {} } };

let browser: ReturnType<typeof browserStorage>;
beforeEach(() => {
  browser = browserStorage();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function wordsOnScreen() {
  return screen
    .queryAllByTestId(OnboardingSelectors.SecretKey)
    .map(({ textContent }) => textContent)
    .join(' ');
}
function show() {
  render(<UnstoredSecretKey secretKey={words} />);
  expect(wordsOnScreen()).toBe('');
  expect(document.body.textContent).toBe('Show Secret Key');
  expect(phraseOnScreen()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show Secret Key' }));
  expect(wordsOnScreen()).toBe(words);
  expect(phraseOnScreen()).toBe('viewed');
}

it.each<[string, Record<string, unknown>, string, string]>([
  ['nothing is stored', {}, newWindowText, otherWalletText],
  ['settings alone are stored', { [ROOT]: { settings: {} } }, newWindowText, otherWalletText],
  ['another wallet is stored', { [ROOT]: storedRoot() }, otherWalletText, newWindowText],
  ['a wallet nobody can name is stored', { [ROOT]: withoutKey }, otherWalletText, newWindowText],
])('says what to do while %s', async (_, stored, told, other) => {
  await browser.local.put(stored);
  show();
  expect(await screen.findByText(told)).toBeTruthy();
  expect(screen.queryByText(other)).toBeNull();
});

it('is not sure when the storage gives no answer', async () => {
  browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
  show();
  expect(await screen.findByText(otherWalletText)).toBeTruthy();
  expect(screen.queryByText(newWindowText)).toBeNull();
});

it('reads it anew each time the words are shown', async () => {
  show();
  await screen.findByText(newWindowText);
  await browser.local.put({ [ROOT]: storedRoot() });
  fireEvent.click(screen.getByRole('button', { name: 'Hide key' }));
  expect(wordsOnScreen()).not.toContain('legal');
  fireEvent.click(screen.getByRole('button', { name: 'Show key' }));
  expect(await screen.findByText(otherWalletText)).toBeTruthy();
  expect(screen.queryByText(newWindowText)).toBeNull();
  expect(wordsOnScreen()).toBe(words);
});
