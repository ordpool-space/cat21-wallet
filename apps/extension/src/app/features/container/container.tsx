import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';

import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';
import { analytics } from '@shared/utils/analytics';

import { initalizeAnalytics, useHandleQueuedBackgroundAnalytics } from '@app/common/app-analytics';
// HACK -- Cat21: see its use below.
import { closeAfterRemoval } from '@app/common/close-after-removal';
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
import { useAppDispatch, useHasStateRehydrated } from '@app/store';
import { userSwitchesAccount } from '@app/store/active/active.slice';

import { useSyncAddressMonitor } from '../address-monitor/use-sync-address-monitor';
import { useRestoreFormState } from '../popup-send-form-restoration/use-restore-form-state';

initalizeAnalytics();

export function Container() {
  const { pathname: locationPathname } = useLocation();
  const pathname = locationPathname as RouteUrls;
  const [isShowingSwitchAccount, setIsShowingSwitchAccount] = useState(false);

  const dispatch = useAppDispatch();
  const hasStateRehydrated = useHasStateRehydrated();
  useSyncAddressMonitor();
  useOnWalletLock(() => closeWindow());
  /* HACK -- Cat21: see `close-after-removal.ts`. Upstream:
  useOnSignOut(() => closeWindow());
  */
  useOnSignOut(() => void closeAfterRemoval());
  useRestoreFormState();
  useHandleQueuedBackgroundAnalytics();
  useOnChangeAccount(accountId => dispatch(userSwitchesAccount(accountId)));
  /* HACK -- Cat21: the active account's address reads go first. */
  useActiveAccountScansFirst();

  useEffect(() => {
    analytics.page('view', `${pathname}`);
  }, [pathname]);

  if (!hasStateRehydrated) return <LoadingSpinner />;

  return (
    <>
      {isShowingSwitchAccount && (
        <SwitchAccountSheet
          isShowing={isShowingSwitchAccount}
          onClose={() => setIsShowingSwitchAccount(false)}
        />
      )}
      <InAppMessages />
      {/* HACK -- Cat21: the message that stays until it is closed. */}
      <KeptToast />
      <ContainerLayout>
        <Outlet context={{ isShowingSwitchAccount, setIsShowingSwitchAccount }} />
      </ContainerLayout>
    </>
  );
}
