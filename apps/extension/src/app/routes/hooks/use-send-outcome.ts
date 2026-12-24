import { useSelector } from 'react-redux';
import { useLocation } from 'react-router';

import { outcomeOfState } from '@shared/cat21/outcome-unknown';

import { shownWallet } from '../page-after-unlock';

/**
 * What the page after a send or a request knows of its transaction (`outcomeOfState`). The page
 * also knows whether the wallet is on another account or network than at the send, which it is
 * too when nobody can tell.
 */
export function useSendOutcome() {
  const { state } = useLocation();
  const isElsewhere = useSelector(shownWallet) !== state?.of;
  return { outcome: outcomeOfState(state), isElsewhere };
}
