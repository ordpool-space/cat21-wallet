import { useMemo, useRef, useState } from 'react';

import { signingWaitMs } from '../coin-on-network';
import type { SigningWait } from '../psbt-signing.types';

interface StartedWait extends SigningWait {
  isEnded(): boolean;
}

/**
 * The reads between Confirm and the signature for a fee that could not be
 * checked: together they have one limit in time, and Cancel can end them until
 * `over` is called. `end` answers at once whether there was something to end,
 * also within the render of the click, and stops the running requests.
 * `isReading` is the state a page renders.
 */
export function useReadBeforeSigning() {
  const [isReading, setIsReading] = useState(false);
  const current = useRef<AbortController | null>(null);
  const actions = useMemo(
    () => ({
      start(): StartedWait {
        const own = new AbortController();
        current.current = own;
        setIsReading(true);
        return {
          signal: AbortSignal.any([own.signal, AbortSignal.timeout(signingWaitMs)]),
          isEnded: () => own.signal.aborted,
          over() {
            if (current.current === own) current.current = null;
            setIsReading(false);
          },
        };
      },
      end(): boolean {
        const running = current.current;
        current.current = null;
        running?.abort();
        return running !== null;
      },
    }),
    []
  );
  return { ...actions, isReading };
}
