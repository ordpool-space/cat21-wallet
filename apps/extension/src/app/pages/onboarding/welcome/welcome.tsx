import { useCallback, useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';
import { analytics } from '@shared/utils/analytics';

import { useOnboardingState } from '@app/common/hooks/auth/use-onboarding-state';
import { useKeyActions } from '@app/common/hooks/use-key-actions';
// HACK -- Cat21: see startOnboarding.
import { StoredWalletNotice, useOnlyWithoutWallet } from '@app/common/stored-wallet-notice';
import { doesBrowserSupportWebUsbApi, isPopupMode, whenPageMode } from '@app/common/utils';
import { openIndexPageInNewTab } from '@app/common/utils/open-in-new-tab';
// HACK -- Cat21: see its use below.
import { useActiveWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';

import { WelcomeLayout } from './welcome.layout';

export function WelcomePage() {
  const navigate = useNavigate();
  const { decodedAuthRequest } = useOnboardingState();

  const keyActions = useKeyActions();
  // HACK -- Cat21: see startOnboarding.
  const onlyWithoutWallet = useOnlyWithoutWallet();
  // HACK -- Cat21: this page opens only in a window without a wallet, see `OnboardingGate`.
  const unsavedSecretKey = useActiveWalletSecretKey();

  const [isGeneratingWallet, setIsGeneratingWallet] = useState(false);

  const startOnboarding = useCallback(async () => {
    if (isPopupMode()) {
      void openIndexPageInNewTab(RouteUrls.Onboarding);
      closeWindow();
      return;
    }
    setIsGeneratingWallet(true);
    // #4517 signout other tabs on wallet create
    /* HACK -- Cat21: a stored wallet stays, whichever window it was made in. Upstream:
    await keyActions.signOut();
    */
    if (!(await onlyWithoutWallet.isFree())) {
      setIsGeneratingWallet(false);
      return;
    }
    keyActions.generateWalletKey();
    analytics.track('generate_new_secret_key');
    if (decodedAuthRequest) {
      return navigate(RouteUrls.SetPassword);
    }
    return navigate(RouteUrls.BackUpSecretKey);
  }, [keyActions, decodedAuthRequest, navigate, onlyWithoutWallet]);

  useEffect(() => {
    return () => setIsGeneratingWallet(false);
  }, []);

  function pageModeRoutingAction(url: string) {
    return whenPageMode({
      full() {
        return navigate(url);
      },
      popup() {
        void openIndexPageInNewTab(url);
        closeWindow();
      },
    });
  }

  const supportsWebUsbAction = pageModeRoutingAction(
    RouteUrls.Onboarding + '/' + RouteUrls.ConnectLedgerStart
  );
  const doesNotSupportWebUsbAction = pageModeRoutingAction(
    RouteUrls.Onboarding + '/' + RouteUrls.LedgerUnsupportedBrowser
  );

  const restoreWallet = pageModeRoutingAction(RouteUrls.SignIn);

  const onSelectConnectLedger = useCallback(async () => {
    /* HACK -- Cat21: see startOnboarding. Upstream:
    await keyActions.signOut();
    */
    if (!(await onlyWithoutWallet.isFree())) return;
    if (doesBrowserSupportWebUsbApi()) {
      return supportsWebUsbAction();
    } else {
      return doesNotSupportWebUsbAction();
    }
  }, [doesNotSupportWebUsbAction, onlyWithoutWallet, supportsWebUsbAction]);

  return (
    <>
      <WelcomeLayout
        isGeneratingWallet={isGeneratingWallet}
        onSelectConnectLedger={onSelectConnectLedger}
        onStartOnboarding={() => startOnboarding()}
        onRestoreWallet={() => restoreWallet()}
        // HACK -- Cat21: why no wallet is made.
        notice={
          <StoredWalletNotice stop={onlyWithoutWallet.stop} unsavedSecretKey={unsavedSecretKey} />
        }
      />
      <Outlet />
    </>
  );
}
