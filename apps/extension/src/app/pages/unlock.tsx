import { Outlet } from 'react-router';

import { Content } from '@app/components/layout';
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
  if (door === 'open') return <FromUnlock />;

  return (
    <>
      <UnlockHeader />
      <Content>
        {/* HACK -- Cat21: Upstream: onSuccess={returnToPreviousRoute} */}
        <RequestPassword showForgotPassword />
        <Outlet />
      </Content>
    </>
  );
}
