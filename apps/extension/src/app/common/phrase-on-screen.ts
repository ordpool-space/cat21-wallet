import { useEffect } from 'react';

type Phrase =
  /** One that no password protects yet. */
  | 'unsaved'
  /** The one of the window's wallet, on its own page or within reach on the page after a crash. */
  | 'stored'
  /** The one a person has shown beside the page, see `secret-key-of-window.tsx`. */
  | 'viewed'
  /** Beside an unsaved one: its page says itself that it was not saved, and shows it. */
  | 'told'
  /** Beside an unsaved one: a person is typing it, see `useTypedPhrase`. */
  | 'typed';
const inOrder: Phrase[] = ['unsaved', 'stored', 'viewed', 'told', 'typed'];

const shown = new Set<{ phrase: Phrase }>();
const listeners = new Set<() => void>();

function tell() {
  for (const listener of [...listeners]) listener();
}

/** What is on the screen now, the first of them in this order. */
export function phraseOnScreen(): Phrase | null {
  const phrases = [...shown].map(({ phrase }) => phrase);
  return inOrder.find(phrase => phrases.includes(phrase)) ?? null;
}

export function isToldByItsPage() {
  return [...shown].some(({ phrase }) => phrase === 'told');
}

export function isBeingTyped() {
  return [...shown].some(({ phrase }) => phrase === 'typed');
}

export function subscribeToPhraseOnScreen(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** For a page with a Secret Key a person may be writing down: the window is not closed meanwhile. */
export function usePhraseOnScreen(phrase: Phrase, isShown = true) {
  useEffect(() => {
    if (!isShown) return;
    const entry = { phrase };
    shown.add(entry);
    tell();
    return () => {
      shown.delete(entry);
      tell();
    };
  }, [phrase, isShown]);
}

/** For the fields a Secret Key is entered in: a single word in them counts. */
export function useTypedPhrase(isTyped: boolean) {
  usePhraseOnScreen('unsaved', isTyped);
  usePhraseOnScreen('typed', isTyped);
}
