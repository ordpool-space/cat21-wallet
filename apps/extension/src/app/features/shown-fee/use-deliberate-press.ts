import { type KeyboardEvent, type MouseEvent, useEffect, useState } from 'react';

import { secondsInMs } from '@leather.io/utils';

/** How long a new number is on the screen before it can be approved. */
const HOLD = secondsInMs(1);

/**
 * Keeps a press that was meant for the number before from approving the one
 * that replaced it. `shownAt` is the moment the number came on the screen, null
 * for one that replaced none.
 *
 * For the first second the button is off (`isHeld`). After it a click counts
 * only when it is the first of its series, and a held key does not count.
 */
export function useDeliberatePress(shownAt: number | null) {
  const [released, setReleased] = useState<number | null>(null);
  useEffect(() => {
    if (shownAt == null) return;
    const timer = setTimeout(() => setReleased(shownAt), HOLD);
    return () => clearTimeout(timer);
  }, [shownAt]);

  const isNew = shownAt != null;
  return {
    isHeld: isNew && released !== shownAt,
    pressProps(onPress: () => unknown) {
      return {
        onClick(event: MouseEvent) {
          if (isNew && event.detail > 1) return;
          void onPress();
        },
        onKeyDown(event: KeyboardEvent) {
          if (isNew && event.repeat) event.preventDefault();
        },
      };
    },
  };
}
