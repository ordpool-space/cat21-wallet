import { useEffect, useState, useSyncExternalStore } from 'react';
import { Outlet } from 'react-router';

// HACK -- Cat21: see its use below.
import { endMissedLock, missedLockReason, subscribeToMissedLock } from '@app/common/missed-lock';
// HACK -- Cat21: what was made before the password belongs to the time before.
import { noteUnlockedHere } from '@app/common/page-load';
import { Content } from '@app/components/layout';
import { NotSignedNotice } from '@app/components/not-signed-notice';
import { RequestPassword } from '@app/components/request-password';
import { UnlockHeader } from '@app/features/container/headers/unlock.header';
// HACK -- Cat21: see Unlock.
import { useWalletDoor } from '@app/routes/hooks/use-wallet-door';
import { FromUnlock } from '@app/routes/to-unlock';

export function Unlock() {
  /* HACK -- Cat21: this page asks only while the wallet is locked. As soon as it is open, the
     page that was open before takes its place, also when the person comes here by Back or
     Forward. Upstream:
  const navigate = useNavigate();
  const location = useLocation();
  // Here we want to return to the previous route. The user could land on any
  // page when the wallet is locked, so we can't assume as single route.
  function returnToPreviousRoute() {
    return whenPageMode({
      full: () => navigate(location.state?.from || '/'),
      popup: () => navigate(-1),
    })();
  }
  */
  const door = useWalletDoor();
  // HACK -- Cat21: a signature was refused, and its page gave way to this one.
  const reason = useSyncExternalStore(subscribeToMissedLock, missedLockReason);
  const [wasLocked] = useState(door === 'locked');
  useEffect(() => {
    if (wasLocked && door === 'open') noteUnlockedHere();
    if (door === 'open') endMissedLock();
  }, [wasLocked, door]);
  if (door === 'open') return <FromUnlock />;

  return (
    <>
      <UnlockHeader />
      <Content>
        {/* HACK -- Cat21: see missedLockReason. */}
        <NotSignedNotice text={reason} onClose={endMissedLock} />
        {/* HACK -- Cat21: Upstream: onSuccess={returnToPreviousRoute} */}
        <RequestPassword showForgotPassword />
        <Outlet />
      </Content>
    </>
  );
}
