import { useEffect, useState } from 'react';

import { useSeen } from '@app/features/shown-fee/use-seen';

/** The browser tells what is in the window with the next picture it draws. */
const answerMs = 2_000;

function canTellWhatIsInWindow() {
  return 'IntersectionObserver' in globalThis && 'ResizeObserver' in globalThis;
}

/**
 * HACK -- Cat21: whether the last word of a Secret Key was in the window while its words were
 * shown; `null` while they are hidden, and then nothing counts. A browser that gives no answer
 * about its window locks nobody in: its words count as seen.
 */
export function useWordsSeen(shownKey: string | null) {
  const canTell = canTellWhatIsInWindow();
  const { isSeen, isToScroll, setBar, setEnd } = useSeen(canTell ? shownKey : null);
  const [unansweredKey, setUnansweredKey] = useState<string | null>(null);
  const isWaiting = canTell && shownKey !== null && !isSeen && !isToScroll;
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(() => setUnansweredKey(shownKey), answerMs);
    return () => clearTimeout(timer);
  }, [isWaiting, shownKey]);
  const isUnanswered = shownKey !== null && (!canTell || (isWaiting && unansweredKey === shownKey));
  return { isSeen: isSeen || isUnanswered, isToScroll, setBar, setEnd };
}
