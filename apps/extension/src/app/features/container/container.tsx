import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';

import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: see their uses below.
import { leaveAfterRemoval, lockWindow } from '@app/common/after-other-window';
import { initalizeAnalytics, useHandleQueuedBackgroundAnalytics } from '@app/common/app-analytics';
import { followAccountSwitch } from '@app/common/follow-account-switch';
import { ContainerLayout } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { SwitchAccountSheet } from '@app/features/dialogs/switch-account-sheet/switch-account-sheet';
import { InAppMessages } from '@app/features/in-app-messages/in-app-messages';
/* HACK -- Cat21: see its use below. */
import { KeptToast } from '@app/features/toasts/kept-toast';
/* HACK -- Cat21: the active account's address reads go first. */
import { useActiveAccountScansFirst } from '@app/query/bitcoin/use-active-account-scans-first';
import { useOnChangeAccount } from '@app/routes/hooks/use-on-change-account';
import { useOnSignOut } from '@app/routes/hooks/use-on-sign-out';
import { useOnWalletLock } from '@app/routes/hooks/use-on-wallet-lock';
// HACK -- Cat21: see its use below.
import { useLeaveOncePaid } from '@app/routes/leave-once-paid';
import { OpenPageProvider } from '@app/routes/to-unlock';
import { useHasStateRehydrated } from '@app/store';

import { useSyncAddressMonitor } from '../address-monitor/use-sync-address-monitor';
import { useRestoreFormState } from '../popup-send-form-restoration/use-restore-form-state';
// HACK -- Cat21: see their uses below.
import { OldWindow } from './old-window';
import { useFinishAccountSearch } from './use-finish-account-search';

initalizeAnalytics();

export function Container() {
  const { pathname: locationPathname } = useLocation();
  const pathname = locationPathname as RouteUrls;
  const [isShowingSwitchAccount, setIsShowingSwitchAccount] = useState(false);

  const hasStateRehydrated = useHasStateRehydrated();
  useSyncAddressMonitor();
  /* HACK -- Cat21: see `after-other-window.ts`. Upstream:
  useOnWalletLock(() => closeWindow());
  useOnSignOut(() => closeWindow());
  */
  useOnWalletLock(walletId => void lockWindow(walletId));
  useOnSignOut(walletId => void leaveAfterRemoval(walletId));
  useRestoreFormState();
  useHandleQueuedBackgroundAnalytics();
  /* HACK -- Cat21: see `follow-account-switch.ts`. Upstream:
  useOnChangeAccount(accountId => dispatch(userSwitchesAccount(accountId)));
  */
  useOnChangeAccount(followAccountSwitch);
  // HACK -- Cat21: no page asks for a payment again that was sent meanwhile.
  useLeaveOncePaid();
  /* HACK -- Cat21: the active account's address reads go first. */
  useActiveAccountScansFirst();
  // HACK -- Cat21: a restored wallet whose accounts were not all looked for.
  useFinishAccountSearch();

  useEffect(() => {
    analytics.page('view', `${pathname}`);
  }, [pathname]);

  if (!hasStateRehydrated) return <LoadingSpinner />;

  return (
    <>
      <InAppMessages />
      {/* HACK -- Cat21: the message that stays until it is closed. */}
      <KeptToast />
      {/* HACK -- Cat21: for a window whose wallet is not the stored one any more. */}
      <OldWindow>
        {/* HACK -- Cat21: with the page, see OldWindow. Upstream: before InAppMessages. */}
        {isShowingSwitchAccount && (
          <SwitchAccountSheet
            isShowing={isShowingSwitchAccount}
            onClose={() => setIsShowingSwitchAccount(false)}
          />
        )}
        <ContainerLayout>
          {/* HACK -- Cat21: tells the gates which page is open. Upstream:
          <Outlet context={{ isShowingSwitchAccount, setIsShowingSwitchAccount }} />
          */}
          <OpenPageProvider>
            <Outlet context={{ isShowingSwitchAccount, setIsShowingSwitchAccount }} />
          </OpenPageProvider>
        </ContainerLayout>
      </OldWindow>
    </>
  );
}
