import { useNavigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { useKeyActions } from '@app/common/hooks/use-key-actions';

import { SignOutSheet } from './sign-out';

interface SignOutProps {
  onClose(): void;
}

export function SignOut({ onClose }: SignOutProps) {
  const { signOut } = useKeyActions();
  const navigate = useNavigate();

  return (
    <SignOutSheet
      isShowing
      onUserDeleteWallet={() => {
        /* HACK -- Cat21: the wallet is reset when `signOut` returns, and what it
           still waits for must not move a person who went on. Upstream:
        void signOut().finally(() => {
          void navigate(RouteUrls.Onboarding);
        });
        */
        void signOut();
        void navigate(RouteUrls.Onboarding);
      }}
      onClose={onClose}
    />
  );
}
