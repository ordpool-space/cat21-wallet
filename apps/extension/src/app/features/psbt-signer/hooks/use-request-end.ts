import { useCallback, useEffect, useState } from 'react';

import { logger } from '@shared/logger';
import { type RequestEnd, readRequestEnd } from '@shared/messaging/answer-on-window-close';

import { requestKeyOfPage } from '@app/common/request-key';

import { requestEndCopy } from '../request-ended-error';

/**
 * Whether the request of this page takes no approval any more, and the
 * sentence that says why. It is read as the page loads, and with `readAgain`.
 * The approval itself reads it once more, right before anything is signed.
 */
export function useRequestEnd() {
  const [end, setEnd] = useState<RequestEnd | null | 'reading'>('reading');
  const readAgain = useCallback(async () => {
    try {
      setEnd(await readRequestEnd(requestKeyOfPage()));
    } catch (e) {
      logger.error('The state of the request cannot be read', e);
      setEnd('gone');
    }
  }, []);
  useEffect(() => void readAgain(), [readAgain]);
  const isReading = end === 'reading';
  return { isReading, reason: isReading || end === null ? null : requestEndCopy[end], readAgain };
}
