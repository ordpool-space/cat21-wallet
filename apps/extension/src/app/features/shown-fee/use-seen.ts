import { useEffect, useRef, useState } from 'react';

interface Seen {
  /** The ref of an element at the end of what has to be seen. */
  setEnd(element: HTMLElement | null): void;
  /**
   * The ref of the element around all that has to be seen and its end, for a page whose
   * lines can grow without other content. What stands beside them, such as a sentence at
   * the button, is not in it. A page that opens details on a click leaves it out.
   */
  setContent(element: HTMLElement | null): void;
  /**
   * The ref of an element in a `footer` that is fixed over the lower edge of the window:
   * what is behind that footer is not in the window. One with the `position` "static" in its
   * style is over nothing.
   */
  setBar(element: HTMLElement | null): void;
  isSeen: boolean;
  /**
   * The end is known to be out of the window and was not in it. Until the window has
   * told, neither this nor `isSeen` is true, so a sentence about it takes no room that
   * decides whether everything fits.
   */
  isToScroll: boolean;
}

function isLaidOut(element: Element | null): element is HTMLElement {
  return element !== null && 'offsetTop' in element;
}

/** Where the element is laid out, whatever moves or scales it while the page opens. */
function topInLayout(element: HTMLElement) {
  let top = 0;
  for (let part: Element | null = element; isLaidOut(part); part = part.offsetParent)
    top += part.offsetTop;
  return top;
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
  const [inBar, setBar] = useState<HTMLElement | null>(null);
  const [told, setTold] = useState<{ shown: string; isSeen: boolean } | null>(null);
  // How far below the start of the content its end stood when it was in the window.
  const seenHeight = useRef(0);
  useEffect(() => {
    if (!end || shown === null) return;
    const watched: string = shown;
    const bar = inBar?.closest('footer') ?? null;
    function covered(): number {
      if (!bar || bar.style.position === 'static') return 0;
      return Math.max(0, Math.ceil(window.innerHeight - bar.getBoundingClientRect().top));
    }
    function height(): number {
      return end && content ? topInLayout(end) - topInLayout(content) : 0;
    }
    // Whole pixels: zoom can round the height one up, and a new line is many more.
    function hasGrown() {
      return height() > seenHeight.current + 1;
    }
    function tell(entries: IntersectionObserverEntry[]) {
      if (entries.some(({ isIntersecting }) => isIntersecting)) {
        seenHeight.current = height();
        setTold({ shown: watched, isSeen: true });
        return;
      }
      const isLonger = hasGrown();
      setTold(now =>
        now?.shown === watched && !isLonger ? now : { shown: watched, isSeen: false }
      );
    }
    // A new observer tells at once whether the end is in the window above the bar.
    function watch(element: HTMLElement, coveredPixels: number) {
      const observer = new IntersectionObserver(tell, {
        rootMargin: `0px 0px -${coveredPixels}px 0px`,
      });
      observer.observe(element);
      return { observer, coveredPixels };
    }
    let watching = watch(end, covered());
    const resized = [content, bar].flatMap(element => element ?? []);
    if (resized.length === 0) return () => watching.observer.disconnect();
    const watchedEnd = end;
    function watchAgain() {
      const coveredNow = covered();
      if (!hasGrown() && coveredNow === watching.coveredPixels) return;
      watching.observer.disconnect();
      watching = watch(watchedEnd, coveredNow);
    }
    const sizes = new ResizeObserver(watchAgain);
    resized.forEach(element => sizes.observe(element));
    const places = new MutationObserver(watchAgain);
    if (bar) places.observe(bar, { attributeFilter: ['style'] });
    return () => {
      sizes.disconnect();
      places.disconnect();
      watching.observer.disconnect();
    };
  }, [content, end, inBar, shown]);
  const isTold = shown !== null && told?.shown === shown;
  return {
    setEnd,
    setContent,
    setBar,
    isSeen: isTold && told.isSeen,
    isToScroll: isTold && !told.isSeen,
  };
}
