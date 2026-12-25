import { useEffect, useRef, useState } from 'react';

interface Seen {
  /** The ref of an element at the end of what has to be seen. */
  setEnd(element: HTMLElement | null): void;
  /**
   * The ref of the element around all that has to be seen, for a page whose lines can grow
   * without other content. A page that opens details on a click leaves it out.
   */
  setContent(element: HTMLElement | null): void;
  isSeen: boolean;
}

/**
 * Whether the end of `shown` was in the window once. It stands for everything on
 * screen, so other content starts unseen; `null` while something is still read,
 * and then nothing counts as seen. With `setContent`, lines that move the end out of
 * the window make it unseen too.
 */
export function useSeen(shown: string | null): Seen {
  const [end, setEnd] = useState<HTMLElement | null>(null);
  const [content, setContent] = useState<HTMLElement | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  // How far below the start of the content its end stood when it was in the window.
  const seenHeight = useRef(0);
  useEffect(() => {
    if (!end || shown === null) return;
    function height(): number {
      if (!end || !content) return 0;
      return end.getBoundingClientRect().top - content.getBoundingClientRect().top;
    }
    // Zoom moves lines by fractions of a pixel, a new line by many.
    function hasGrown() {
      return height() >= seenHeight.current + 1;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) {
        seenHeight.current = height();
        setSeen(shown);
      } else if (hasGrown()) {
        setSeen(null);
      }
    });
    observer.observe(end);
    if (!content) return () => observer.disconnect();
    // An element that is observed anew is told at once whether it is in the window.
    const lines = new ResizeObserver(() => {
      if (!hasGrown()) return;
      observer.unobserve(end);
      observer.observe(end);
    });
    lines.observe(content);
    return () => {
      lines.disconnect();
      observer.disconnect();
    };
  }, [content, end, shown]);
  return { setEnd, setContent, isSeen: shown !== null && seen === shown };
}
