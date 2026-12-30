import { useMemo, useRef, useState } from 'react';

/**
 * The signing of a request runs once at a time. `isStarted` answers at once,
 * also within one render, where two clicks see the same state; `isRunning` is
 * the state a page renders.
 */
export function useRunOnce() {
  const [isRunning, setIsRunning] = useState(false);
  const started = useRef(false);
  const actions = useMemo(
    () => ({
      isStarted: () => started.current,
      async run(work: () => Promise<unknown>) {
        if (started.current) return;
        started.current = true;
        setIsRunning(true);
        try {
          await work();
        } finally {
          started.current = false;
          setIsRunning(false);
        }
      },
    }),
    []
  );
  return { ...actions, isRunning };
}
