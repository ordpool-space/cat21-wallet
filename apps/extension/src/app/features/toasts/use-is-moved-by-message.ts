import { useContext, useEffect, useState } from 'react';

import { secondsInMs } from '@leather.io/utils';

import { ToastContext } from './use-toast';

/**
 * Whether a message that stays has come or gone within the last second. It moves the page, and
 * a press meant for what was there before must approve nothing.
 */
export function useIsMovedByMessage() {
  const kept = useContext(ToastContext)?.kept;
  const [settled, setSettled] = useState(kept);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(kept), secondsInMs(1));
    return () => clearTimeout(timer);
  }, [kept]);
  return settled !== kept;
}
