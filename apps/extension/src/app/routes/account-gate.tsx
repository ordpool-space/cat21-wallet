import { ReactNode } from 'react';
import { Navigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

// HACK -- Cat21: see AccountGate.
import { useWalletDoor } from './hooks/use-wallet-door';
import { ToUnlock } from './to-unlock';

/** @knipignore -- pinned by account-gate.spec.ts */
export {
  shouldNavigateToOnboardingStartPage,
  shouldNavigateToUnlockWalletPage,
} from './hooks/use-wallet-door';

interface AccountGateProps {
  children?: ReactNode;
}
export function AccountGate({ children }: AccountGateProps) {
  /* HACK -- Cat21: the password page asks the same question (`use-wallet-door.ts`), takes the
     place of this page and is told which one it is. Upstream:
  const currentKeyDetails = useActiveSoftwareKey();
  const hasDefaultInMemorySecretKey = useHasActiveInMemoryWalletSecretKey();

  const isLedger = useHasLedgerKeys();
  if (isLedger) return children;

  if (shouldNavigateToOnboardingStartPage(currentKeyDetails))
    return <Navigate to={RouteUrls.Onboarding} />;

  if (shouldNavigateToUnlockWalletPage(hasDefaultInMemorySecretKey))
    return <Navigate to={RouteUrls.Unlock} />;
  */
  const door = useWalletDoor();

  if (door === 'no wallet') return <Navigate to={RouteUrls.Onboarding} />;

  if (door === 'locked') return <ToUnlock />;

  return children;
}
