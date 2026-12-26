import { type RefObject, useEffect, useState } from 'react';

/** The room for words above the bar, below which the bar stands after them. */
const leastRoomAboveBar = 160;

/**
 * HACK -- Cat21: whether a bar at the lower edge of the window is too high for it. It stands after
 * the words then, so that every word and every button can be reached. It goes back to the edge with
 * another window only: a sentence that leaves the bar does not move it.
 */
export function useBarAfterWords(ref: RefObject<HTMLElement | null>) {
  const [isAfterWords, setIsAfterWords] = useState(false);
  useEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const watched = bar;
    function isTooHigh() {
      return watched.offsetHeight + leastRoomAboveBar > window.innerHeight;
    }
    function onBarResize() {
      const isNow = isTooHigh();
      setIsAfterWords(before => before || isNow);
    }
    function onWindowResize() {
      setIsAfterWords(isTooHigh());
    }
    onBarResize();
    window.addEventListener('resize', onWindowResize);
    const sizes = 'ResizeObserver' in globalThis ? new ResizeObserver(onBarResize) : null;
    sizes?.observe(bar);
    return () => {
      window.removeEventListener('resize', onWindowResize);
      sizes?.disconnect();
    };
  }, [ref]);
  return isAfterWords;
}
