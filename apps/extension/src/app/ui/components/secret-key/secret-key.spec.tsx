// @vitest-environment jsdom
/**
 * @test-kind component
 * Real:   the Secret Key with its buttons, the copying up to the call of the browser
 * Faked:  the way to the next page, `execCommand` of the browser, analytics, where things are laid out
 * Proves: when the backup button is ready, and when the page scrolls to the words
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

import { SecretKey } from './secret-key';

const navigate = vi.hoisted(() => vi.fn<(to: string) => void>());
vi.mock('react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));

/** The first words of the BIP39 list, and two reference vectors of BIP39. */
const words =
  'abandon ability able about above absent absorb abstract absurd abuse access accident';
const otherWords = 'gravity machine north sort system female filter attitude volume fold club stay';
const wordsWithRepeats =
  'legal winner thank year wave sausage worth useful legal winner thank yellow';
const hidden = Array(12).fill('******').join(' ');

const copy = vi.fn<(text: string | undefined) => boolean>();
beforeEach(() => {
  navigate.mockClear();
  copy.mockReset().mockReturnValue(true);
  // jsdom has none.
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: () => copy(document.querySelector('textarea')?.value),
  });
});
afterEach(cleanup);

function press(id: string) {
  fireEvent.click(screen.getByTestId(id));
}
/** Presses it, and says whether the page went on. */
function isReady() {
  navigate.mockClear();
  press(OnboardingSelectors.BackUpSecretKeyBtn);
  return navigate.mock.calls.length > 0;
}
function wordsOnPage() {
  return screen
    .getAllByTestId(OnboardingSelectors.SecretKey)
    .map(({ textContent }) => textContent)
    .join(' ');
}

describe('the backup button is ready once the Secret Key was shown', () => {
  it('on the page', () => {
    render(<SecretKey secretKey={words} />);
    expect(wordsOnPage()).toBe(hidden);
    expect(isReady()).toBe(false);
    press(SettingsSelectors.ShowSecretKeyBtn);
    expect(wordsOnPage()).toBe(words);
    expect(isReady()).toBe(true);
    expect(navigate.mock.calls).toEqual([[RouteUrls.SetPassword]]);
  });

  it('to the clipboard', () => {
    render(<SecretKey secretKey={words} />);
    expect(isReady()).toBe(false);
    press(SettingsSelectors.CopyKeyToClipboardBtn);
    expect(copy.mock.calls).toEqual([[words]]);
    expect(screen.getByText('Copied!')).toBeTruthy();
    expect(wordsOnPage()).toBe(hidden);
    expect(isReady()).toBe(true);
  });

  it('and stays ready when it is hidden again', () => {
    render(<SecretKey secretKey={words} />);
    press(SettingsSelectors.ShowSecretKeyBtn);
    press(SettingsSelectors.ShowSecretKeyBtn);
    expect(wordsOnPage()).toBe(hidden);
    expect(isReady()).toBe(true);
  });

  it('and waits while the browser does not copy', () => {
    copy.mockReturnValue(false);
    render(<SecretKey secretKey={words} />);
    press(SettingsSelectors.CopyKeyToClipboardBtn);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId(SettingsSelectors.CopyKeyToClipboardBtn).textContent).toContain(
      'Copy'
    );
    expect(isReady()).toBe(false);
    copy.mockReturnValue(true);
    act(() => press(SettingsSelectors.CopyKeyToClipboardBtn));
    expect(isReady()).toBe(true);
  });

  it('and waits on a page that opens anew', () => {
    const { unmount } = render(<SecretKey secretKey={words} />);
    press(SettingsSelectors.ShowSecretKeyBtn);
    expect(isReady()).toBe(true);
    unmount();
    render(<SecretKey secretKey={words} />);
    expect(wordsOnPage()).toBe(hidden);
    expect(isReady()).toBe(false);
  });

  it.each([SettingsSelectors.ShowSecretKeyBtn, SettingsSelectors.CopyKeyToClipboardBtn])(
    'and waits for each other Secret Key, which is hidden at first: %s',
    button => {
      const { rerender } = render(<SecretKey secretKey={words} />);
      press(button);
      expect(isReady()).toBe(true);
      rerender(<SecretKey secretKey={otherWords} />);
      expect(wordsOnPage()).toBe(hidden);
      expect(isReady()).toBe(false);
      press(SettingsSelectors.ShowSecretKeyBtn);
      expect(wordsOnPage()).toBe(otherWords);
      expect(isReady()).toBe(true);
    }
  );
});

it('no word of another Secret Key stays on the page, also one that is in it twice', () => {
  const { rerender } = render(<SecretKey secretKey={wordsWithRepeats} />);
  press(SettingsSelectors.ShowSecretKeyBtn);
  expect(wordsOnPage()).toBe(wordsWithRepeats);
  rerender(<SecretKey secretKey={otherWords} />);
  expect(wordsOnPage()).toBe(hidden);
  press(SettingsSelectors.ShowSecretKeyBtn);
  expect(wordsOnPage()).toBe(otherWords);
});

describe('a press on "Show key" brings the words into view', () => {
  /** How the page scrolled, and the first number in what it scrolled to. */
  const scrolledTo = vi.fn<(options: unknown, firstNumber: string | null | undefined) => void>();

  function boxOf(top: number, bottom: number) {
    return new DOMRect(0, top, 390, bottom - top);
  }
  /** The buttons have a place of their own; every other element has the one of the words. */
  function layOut({ words: [top, bottom], buttons }: { words: [number, number]; buttons: number }) {
    vi.spyOn(window.Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element
    ) {
      const isWords = this.querySelector(`[data-testid="${OnboardingSelectors.SecretKey}"]`);
      return isWords ? boxOf(top, bottom) : boxOf(buttons, buttons + 140);
    });
  }

  beforeEach(() => {
    scrolledTo.mockClear();
    // jsdom has none.
    Object.defineProperty(window.Element.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: Element, options: unknown) {
        scrolledTo(options, this.querySelector('span')?.textContent);
      },
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(window.Element.prototype, 'scrollIntoView');
  });

  it.each([
    ['they start behind the buttons', { words: [470, 1_086], buttons: 460 }],
    ['the last ones are behind the buttons', { words: [100, 716], buttons: 460 }],
    ['the first ones are above the window', { words: [-1, 400], buttons: 460 }],
  ] satisfies [string, Parameters<typeof layOut>[0]][])('when %s', (_, places) => {
    layOut(places);
    render(<SecretKey secretKey={words} />);
    expect(scrolledTo).not.toHaveBeenCalled();
    press(SettingsSelectors.ShowSecretKeyBtn);
    expect(wordsOnPage()).toBe(words);
    expect(scrolledTo.mock.calls).toEqual([[{ block: 'start' }, '1.']]);
  });

  it('but the page stays where all of them are in view', () => {
    layOut({ words: [0, 460], buttons: 460 });
    render(<SecretKey secretKey={words} />);
    press(SettingsSelectors.ShowSecretKeyBtn);
    expect(wordsOnPage()).toBe(words);
    expect(scrolledTo).not.toHaveBeenCalled();
  });

  it('and neither "Hide key" nor "Copy" moves the page', () => {
    layOut({ words: [470, 1_086], buttons: 460 });
    render(<SecretKey secretKey={words} />);
    press(SettingsSelectors.CopyKeyToClipboardBtn);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(scrolledTo).not.toHaveBeenCalled();
    press(SettingsSelectors.ShowSecretKeyBtn);
    expect(scrolledTo).toHaveBeenCalledTimes(1);
    press(SettingsSelectors.ShowSecretKeyBtn);
    expect(wordsOnPage()).toBe(hidden);
    expect(scrolledTo).toHaveBeenCalledTimes(1);
  });
});
