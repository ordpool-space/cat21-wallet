import { useEffect, useState } from 'react';

interface Seen {
  /** The ref of an element at the end of what has to be seen. */
  setEnd(element: HTMLElement | null): void;
  isSeen: boolean;
}

/** Whether the end of `request`'s text was in the window once; another request starts unseen. */
export function useSeen(request: string): Seen {
  const [end, setEnd] = useState<HTMLElement | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  useEffect(() => {
    if (!end) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) setSeen(request);
    });
    observer.observe(end);
    return () => observer.disconnect();
  }, [end, request]);
  return { setEnd, isSeen: seen === request };
}
