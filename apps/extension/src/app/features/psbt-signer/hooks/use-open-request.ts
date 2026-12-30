import { useEffect, useMemo, useRef } from 'react';

/**
 * Whether the page of a request is still open, for work that goes on after a
 * read of the network: from the page's first render until it unmounts or
 * `close` is called.
 */
export function useOpenRequest() {
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  return useMemo(
    () => ({
      isOpen: () => isOpen.current,
      close() {
        isOpen.current = false;
      },
    }),
    []
  );
}
