import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react';

import { secondsInMs } from '@leather.io/utils';

import { useIsMovedByMessage } from '@app/features/toasts/use-is-moved-by-message';

/** How long something is on the screen before it can be approved. */
const HOLD = secondsInMs(1);

/**
 * Keeps a press that was meant for something else from approving what came under
 * the pointer: a screen that opens where another button was, a button that turns
 * on, or a new number in place of the one before. `shown` names what the button
 * approves; it is `null` while there is nothing to approve.
 *
 * The button is off (`isHeld`) without `shown`, for the first second with it, and
 * again after every change of it, whenever the window comes to the front and when a
 * message moves the page. After that a click counts only when it is the first of its
 * series, and a held key does not count.
 */
export function useDeliberatePress(shown: string | null) {
  const [released, setReleased] = useState<string | null>(null);
  const isMoved = useIsMovedByMessage();
  const [timesInFront, setTimesInFront] = useState(0);
  // Read at the press, which can follow a focus before the next render.
  const isOpen = useRef(false);
  // State adjusted during render, React's pattern for a changed input.
  if (released !== null && released !== shown) setReleased(null);

  useEffect(() => {
    if (shown === null) return;
    const timer = setTimeout(() => {
      isOpen.current = true;
      setReleased(shown);
    }, HOLD);
    return () => {
      isOpen.current = false;
      clearTimeout(timer);
    };
  }, [shown, timesInFront]);

  useEffect(() => {
    function onFront() {
      if (document.visibilityState === 'hidden') return;
      isOpen.current = false;
      setReleased(null);
      setTimesInFront(times => times + 1);
    }
    window.addEventListener('focus', onFront);
    document.addEventListener('visibilitychange', onFront);
    return () => {
      window.removeEventListener('focus', onFront);
      document.removeEventListener('visibilitychange', onFront);
    };
  }, []);

  return {
    isHeld: shown === null || released !== shown || isMoved,
    pressProps(onPress: () => unknown) {
      return {
        onClick(event: MouseEvent) {
          if (event.detail > 1 || !isOpen.current) return;
          void onPress();
        },
        onKeyDown(event: KeyboardEvent) {
          if (event.repeat) event.preventDefault();
        },
      };
    },
  };
}
