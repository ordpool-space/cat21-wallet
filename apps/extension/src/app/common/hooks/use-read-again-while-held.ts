import { useEffect, useRef } from 'react';

import { secondsInMs } from '@leather.io/utils';

/**
 * How often a window that holds its button reads again.
 *
 * @knipignore -- the specs wait one interval
 */
export const readAgainInterval = secondsInMs(15);

/**
 * The one rule of a window that holds its button because funds are missing, a
 * read failed or a coin is not checked yet: every 15 seconds it reads that part
 * again, so it opens by itself, and only a certain answer ends the repeats.
 * `readAgain` reads what is still open and nothing that is answered. One repeat
 * runs at a time, however long it takes, and a hidden window reads nothing.
 */
export function useReadAgainWhileHeld(isHeld: boolean, readAgain: () => Promise<unknown>) {
  const latest = useRef(readAgain);
  latest.current = readAgain;
  const isReading = useRef(false);

  useEffect(() => {
    if (!isHeld) return;
    const timer = setInterval(() => {
      if (isReading.current || document.visibilityState === 'hidden') return;
      isReading.current = true;
      void latest.current().finally(() => {
        isReading.current = false;
      });
    }, readAgainInterval);
    return () => clearInterval(timer);
  }, [isHeld]);
}
