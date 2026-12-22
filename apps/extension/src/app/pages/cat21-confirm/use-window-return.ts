import { useEffect, useRef } from 'react';

/** Runs `onReturn` whenever the person comes back to this window or tab. */
export function useWindowReturn(onReturn: () => void) {
  const latest = useRef(onReturn);
  latest.current = onReturn;
  useEffect(() => {
    function returned() {
      if (document.visibilityState !== 'hidden') latest.current();
    }
    window.addEventListener('focus', returned);
    document.addEventListener('visibilitychange', returned);
    return () => {
      window.removeEventListener('focus', returned);
      document.removeEventListener('visibilitychange', returned);
    };
  }, []);
}
