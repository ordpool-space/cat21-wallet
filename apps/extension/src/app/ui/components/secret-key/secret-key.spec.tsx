// @vitest-environment jsdom
/**
 * @test-kind component
 * Real:   the Secret Key with its buttons, the copying up to the call of the browser
 * Faked:  the way to the next page, `execCommand` of the browser, analytics, where things are laid out
 * Proves: when the backup button is ready and what it says while it waits, and when the page scrolls to the words
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import {
  isWatched,
  openWindow,
  scrollToEnd,
  scrollUp,
  setContentHeight,
} from '@tests/unit/scrolled-window';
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

describe('the backup button waits until the last word was in the window', () => {
  const sentence = 'Scroll down to see all words.';
  /** A reference vector of BIP39 with 24 words. */
  const longWords =
    'hamster diagram private dutch cause delay private meat slide toddler razor book happy fancy gospel tennis maple dilemma loan word shrug inflict delay length';

  function button() {
    return screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.BackUpSecretKeyBtn);
  }
  function expectWaiting() {
    expect(button().disabled).toBe(true);
    const text = screen.getByText(sentence);
    expect(text.closest('[role="status"]')).not.toBeNull();
    expect(button().getAttribute('aria-describedby')).toBe(text.id);
    expect(text.id).not.toBe('');
  }
  function expectFree() {
    expect(button().disabled).toBe(false);
    expect(screen.queryByText(sentence)).toBeNull();
    expect(button().getAttribute('aria-describedby')).toBeNull();
  }
  /** Off as on a page that has just opened: it says nothing about words that are hidden. */
  function expectOff() {
    expect(button().disabled).toBe(true);
    expect(screen.queryByText(sentence)).toBeNull();
    expect(button().getAttribute('aria-describedby')).toBeNull();
  }

  beforeEach(() => openWindow({ isInView: false }));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe.each([
    [12, words],
    [24, longWords],
  ])('of %i', (count, secretKey) => {
    it('and says so', () => {
      render(<SecretKey secretKey={secretKey} />);
      expect(screen.getAllByTestId(OnboardingSelectors.SecretKey)).toHaveLength(count);
      expectOff();
      press(SettingsSelectors.ShowSecretKeyBtn);
      expectWaiting();
      expect(isReady()).toBe(false);
      act(scrollToEnd);
      expectFree();
      expect(isReady()).toBe(true);
    });

    it('and not at all where every word is in the window at once', () => {
      openWindow({ isInView: true });
      render(<SecretKey secretKey={secretKey} />);
      expectOff();
      press(SettingsSelectors.ShowSecretKeyBtn);
      expectFree();
    });
  });

  it('and hidden words that go by do not count', () => {
    render(<SecretKey secretKey={words} />);
    expect(isWatched()).toBe(false);
    act(scrollToEnd);
    expectOff();
    act(scrollUp);
    press(SettingsSelectors.ShowSecretKeyBtn);
    expectWaiting();
    press(SettingsSelectors.ShowSecretKeyBtn);
    expectOff();
    act(scrollToEnd);
    expectOff();
    act(scrollUp);
    press(SettingsSelectors.ShowSecretKeyBtn);
    expectWaiting();
  });

  it('and not again once they were seen, whether they are hidden, shown or scrolled away', () => {
    render(<SecretKey secretKey={words} />);
    press(SettingsSelectors.ShowSecretKeyBtn);
    act(scrollToEnd);
    act(scrollUp);
    expectFree();
    press(SettingsSelectors.ShowSecretKeyBtn);
    expect(wordsOnPage()).toBe(hidden);
    expectFree();
    press(SettingsSelectors.ShowSecretKeyBtn);
    expect(wordsOnPage()).toBe(words);
    expectFree();
  });

  it('but not after "Copy", also with the words on the page', () => {
    render(<SecretKey secretKey={words} />);
    press(SettingsSelectors.ShowSecretKeyBtn);
    expectWaiting();
    press(SettingsSelectors.CopyKeyToClipboardBtn);
    expectFree();
  });

  it('and does so for each other Secret Key', () => {
    const { rerender } = render(<SecretKey secretKey={words} />);
    press(SettingsSelectors.ShowSecretKeyBtn);
    act(scrollToEnd);
    expectFree();
    act(scrollUp);
    rerender(<SecretKey secretKey={longWords} />);
    expectOff();
    press(SettingsSelectors.ShowSecretKeyBtn);
    expectWaiting();
  });

  describe('and a browser that gives no answer locks nobody in', () => {
    it('without anything that could tell', () => {
      vi.stubGlobal('IntersectionObserver', undefined);
      Reflect.deleteProperty(globalThis, 'IntersectionObserver');
      render(<SecretKey secretKey={words} />);
      expectOff();
      press(SettingsSelectors.ShowSecretKeyBtn);
      expectFree();
    });

    it('when it stays silent', () => {
      vi.useFakeTimers();
      class SilentObserver {
        observe = () => undefined;
        disconnect = () => undefined;
      }
      vi.stubGlobal('IntersectionObserver', SilentObserver);
      render(<SecretKey secretKey={words} />);
      act(() => void vi.advanceTimersByTime(10_000));
      expectOff();
      press(SettingsSelectors.ShowSecretKeyBtn);
      act(() => void vi.advanceTimersByTime(1_999));
      expectOff();
      act(() => void vi.advanceTimersByTime(1));
      expectFree();
      press(SettingsSelectors.ShowSecretKeyBtn);
      expectFree();
    });

    it('and an answer that comes after all counts', () => {
      vi.useFakeTimers();
      const answers: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
      class LateObserver {
        constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
          answers.push(tell);
        }
        observe = () => undefined;
        disconnect = () => undefined;
      }
      function answer(isIntersecting: boolean) {
        act(() => answers.at(-1)?.([{ isIntersecting }]));
      }
      vi.stubGlobal('IntersectionObserver', LateObserver);
      render(<SecretKey secretKey={words} />);
      press(SettingsSelectors.ShowSecretKeyBtn);
      act(() => void vi.advanceTimersByTime(2_000));
      expectFree();
      answer(false);
      expectWaiting();
      act(() => void vi.advanceTimersByTime(60_000));
      expectWaiting();
      answer(true);
      expectFree();
    });

    it('but one that says the last word is out of the window is an answer', () => {
      vi.useFakeTimers();
      render(<SecretKey secretKey={words} />);
      press(SettingsSelectors.ShowSecretKeyBtn);
      act(() => void vi.advanceTimersByTime(60_000));
      expectWaiting();
    });
  });

  describe('and the buttons leave room for the words', () => {
    const opened = window.innerHeight;
    function resizeTo(height: number) {
      window.innerHeight = height;
      act(() => void window.dispatchEvent(new window.Event('resize')));
    }
    function placeOfButtons() {
      return button().closest('footer')?.style.position;
    }
    function setBarHeight(height: number) {
      vi.spyOn(window.HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height);
    }
    function growTo(height: number) {
      setBarHeight(height);
      // It tells everything that watches a size.
      act(() => setContentHeight(document.createElement('div'), 0));
    }
    beforeEach(() => setBarHeight(170));
    afterEach(() => {
      window.innerHeight = opened;
    });

    it('at the lower edge of a window that is high enough, and after the words in a lower one', () => {
      resizeTo(330);
      render(<SecretKey secretKey={words} />);
      expect(placeOfButtons()).toBe('');
      resizeTo(329);
      expect(placeOfButtons()).toBe('static');
      resizeTo(330);
      expect(placeOfButtons()).toBe('');
    });

    it('after the words once they grow too high, also when they shrink again', () => {
      resizeTo(330);
      render(<SecretKey secretKey={words} />);
      expect(placeOfButtons()).toBe('');
      growTo(171);
      expect(placeOfButtons()).toBe('static');
      growTo(140);
      expect(placeOfButtons()).toBe('static');
      resizeTo(330);
      expect(placeOfButtons()).toBe('');
    });

    it('after the words from the start in a low window', () => {
      resizeTo(329);
      render(<SecretKey secretKey={words} />);
      expect(placeOfButtons()).toBe('static');
    });
  });
});
