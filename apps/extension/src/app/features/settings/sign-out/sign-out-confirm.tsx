import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

// HACK -- Cat21: see onUserDeleteWallet.
import { logger } from '@shared/logger';
import { RouteUrls } from '@shared/route-urls';

import { useKeyActions } from '@app/common/hooks/use-key-actions';
// HACK -- Cat21: see onUserDeleteWallet.
import { removalFailedText } from '@app/common/wallet-change-texts';

import { SignOutSheet } from './sign-out';

interface SignOutProps {
  onClose(): void;
}

export function SignOut({ onClose }: SignOutProps) {
  const { signOut } = useKeyActions();
  const navigate = useNavigate();
  // HACK -- Cat21: see onUserDeleteWallet.
  const [isBusy, setIsBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);

  return (
    <SignOutSheet
      isShowing
      onUserDeleteWallet={() => {
        /* HACK -- Cat21: the wallet is gone once the service worker says so, and the sheet
           stays until then. A person who went on meanwhile is not moved. Upstream:
        void signOut().finally(() => {
          void navigate(RouteUrls.Onboarding);
        });
        */
        setIsBusy(true);
        setFailure(null);
        signOut().then(
          () => {
            if (isShown.current) void navigate(RouteUrls.Onboarding);
          },
          (error: unknown) => {
            logger.error('The wallet was not removed', { error: String(error) });
            setFailure(removalFailedText(error));
            setIsBusy(false);
          }
        );
      }}
      isBusy={isBusy}
      failure={failure}
      onClose={onClose}
    />
  );
}
