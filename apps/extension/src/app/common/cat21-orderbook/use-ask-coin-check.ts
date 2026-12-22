import { useState } from 'react';

import { askCat21Spend, askOverCat21SpendPort } from '@shared/cat21-spend-messages';
import type { SpentCoinRefusal } from '@shared/cat21/spent-coin-refusals';

import { askCoinCheck } from '@background/cat21/cat21-deps-io';

const SPENT: SpentCoinRefusal[] = ['coin-already-spent', 'coin-maybe-spent'];

/**
 * The check of a cat's coin before an ask of this page goes out (`askCoinCheck`).
 * The service worker keeps the coins this wallet's broadcasts spent, so the page
 * asks it, and counts every spend since this hook was mounted, before the page
 * reads the cat. No answer is no word on the coin, and refuses.
 */
export function useAskCoinCheck() {
  const [check] = useState(() => {
    const since = Date.now();
    return askCoinCheck(async outpoint => {
      const reply = await askCat21Spend(
        message => askOverCat21SpendPort(info => chrome.runtime.connect(info), message),
        { source: 'cat21-spend', kind: 'coin-state', outpoint, since }
      );
      if (reply.ok) return false;
      if (SPENT.some(reason => reason === reply.reason)) return true;
      throw new Error(reply.reason);
    });
  });
  return check;
}
