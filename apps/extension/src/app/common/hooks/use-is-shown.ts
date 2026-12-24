import { useCallback, useEffect, useRef } from 'react';

/** Tells, after a wait, whether the person is still on the page that asks. */
export function useIsShown() {
  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);
  return useCallback(() => isShown.current, []);
}
