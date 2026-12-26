import { useNavigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { useKeyActions } from '@app/common/hooks/use-key-actions';

import { useStateForUnlock } from '../to-unlock';

/** The "Lock" of the settings: the password page takes the place of the page that is open. */
export function useLock() {
  const { lockWallet } = useKeyActions();
  const navigate = useNavigate();
  const readState = useStateForUnlock();
  return () => {
    const state = readState();
    return lockWallet({
      afterLock: () => void navigate(RouteUrls.Unlock, { replace: true, state }),
    });
  };
}
