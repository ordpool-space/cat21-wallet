import { useEffect } from 'react';

/** Whose Secret Key a page shows: one that no password protects yet, or the stored wallet's. */
type Phrase = 'unsaved' | 'stored';

const shown = new Set<{ phrase: Phrase }>();
const listeners = new Set<() => void>();

function tell() {
  for (const listener of [...listeners]) listener();
}

/** What is on the screen now; an unsaved Secret Key counts before a stored one. */
export function phraseOnScreen(): Phrase | null {
  const phrases = [...shown].map(({ phrase }) => phrase);
  return phrases.includes('unsaved') ? 'unsaved' : (phrases[0] ?? null);
}

export function subscribeToPhraseOnScreen(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** For a page with a Secret Key a person may be writing down: the window is not reloaded meanwhile. */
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
