import { useEffect } from 'react';

type Phrase =
  /** One that no password protects yet. */
  | 'unsaved'
  /** The one of the window's wallet, on its own page or within reach on the page after a crash. */
  | 'stored'
  /** The one a person has shown beside the page, see `secret-key-of-window.tsx`. */
  | 'viewed'
  /** Beside an unsaved one: its page says itself that it was not saved, and shows it. */
  | 'told';
const inOrder: Phrase[] = ['unsaved', 'stored', 'viewed', 'told'];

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
