import { type KeyboardEvent, type MouseEvent, useEffect, useState } from 'react';

import { secondsInMs } from '@leather.io/utils';

import { useIsMovedByMessage } from '@app/features/toasts/use-is-moved-by-message';

/** How long something is on the screen before it can be approved. */
const HOLD = secondsInMs(1);

/**
 * Keeps a press that was meant for something else from approving what came under
 * the pointer: a screen that opens where another button was, or a new number in
 * place of the one before. `shown` names what the button approves.
 *
 * For the first second the button is off (`isHeld`), and again after every
 * change of `shown` and when a message moves the page. After it a click counts
 * only when it is the first of its series, and a held key does not count.
 */
export function useDeliberatePress(shown: string) {
  const [released, setReleased] = useState<string | null>(null);
  const isMoved = useIsMovedByMessage();
  // State adjusted during render, React's pattern for a changed input.
  if (released != null && released !== shown) setReleased(null);
  useEffect(() => {
    const timer = setTimeout(() => setReleased(shown), HOLD);
    return () => clearTimeout(timer);
  }, [shown]);

  return {
    isHeld: released === null || isMoved,
    pressProps(onPress: () => unknown) {
      return {
        onClick(event: MouseEvent) {
          if (event.detail > 1) return;
          void onPress();
        },
        onKeyDown(event: KeyboardEvent) {
          if (event.repeat) event.preventDefault();
        },
      };
    },
  };
}
