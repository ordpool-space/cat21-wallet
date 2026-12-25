import { Outlet, Route } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { ReceiveBtcModal } from '@app/pages/receive/receive-btc';
import { ReceiveSheet } from '@app/pages/receive/receive-dialog';
import { ReceiveStxModal } from '@app/pages/receive/receive-stx';
// HACK -- Cat21: see its use below.
import { AccountGate } from '@app/routes/account-gate';

/* HACK -- Cat21: an address is shown only of a wallet that this window stored or read at its
   start, and that is unlocked. Upstream:
  <Route>
*/
export const receiveRoutes = (
  <Route
    element={
      <AccountGate>
        <Outlet />
      </AccountGate>
    }
  >
    <Route path={RouteUrls.Receive} element={<ReceiveSheet />} />
    <Route path={RouteUrls.ReceiveStx} element={<ReceiveStxModal />} />
    <Route path={RouteUrls.ReceiveBtc} element={<ReceiveBtcModal />} />
    <Route path={RouteUrls.ReceiveBtcTaproot} element={<ReceiveBtcModal type="btc-taproot" />} />
    <Route path={RouteUrls.ReceiveCollectible} element={<ReceiveSheet type="collectible" />} />
  </Route>
);
