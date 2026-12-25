import { useSelector } from 'react-redux';
import { useLocation } from 'react-router';

import { shownWallet } from '../page-after-unlock';

export type Outcome = 'none' | 'failed' | 'unknown' | 'late';

/**
 * What the page after a send or a request knows of its transaction. `none` is a page nobody
 * opened with an outcome: it says nothing about a transaction. `late` is one whose send was
 * over once its own page was gone (`LateResult`). The page also knows whether the wallet is on
 * another account or network than at the send, which it is too when nobody can tell.
 */
export function useSendOutcome(): { outcome: Outcome; isElsewhere: boolean } {
  const { state } = useLocation();
  const isElsewhere = useSelector(shownWallet) !== state?.of;
  if (state?.isOutcomeUnknown === true) return { outcome: 'unknown', isElsewhere };
  if (state?.late === 'sent' || state?.late === 'failed') return { outcome: 'late', isElsewhere };
  const isFailed = state?.error !== undefined || state?.title !== undefined;
  return { outcome: isFailed ? 'failed' : 'none', isElsewhere };
}
