import { useEffect, useState } from 'react';

interface Seen {
  /** The ref of an element at the end of what has to be seen. */
  setEnd(element: HTMLElement | null): void;
  isSeen: boolean;
}

/**
 * Whether the end of `shown` was in the window once. It stands for everything on
 * screen, so other content starts unseen; `null` while something is still read,
 * and then nothing counts as seen.
 */
export function useSeen(shown: string | null): Seen {
  const [end, setEnd] = useState<HTMLElement | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  useEffect(() => {
    if (!end || shown === null) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) setSeen(shown);
    });
    observer.observe(end);
    return () => observer.disconnect();
  }, [end, shown]);
  return { setEnd, isSeen: shown !== null && seen === shown };
}
