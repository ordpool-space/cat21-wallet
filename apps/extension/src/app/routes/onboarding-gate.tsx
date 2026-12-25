import { ReactNode } from 'react';
import { Navigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

// HACK -- Cat21: see isForRestored.
import { phraseToRestore } from '@app/common/phrase-to-restore';

// HACK -- Cat21: see OnboardingGate.
import { useWalletDoor } from './hooks/use-wallet-door';
import { ToUnlock } from './to-unlock';

/* HACK -- Cat21: `use-wallet-door.ts` answers this for all gates. Upstream:
function hasAlreadyMadeWalletAndPlaintextKeyInMemory(
  hasInMemorySecretKey: boolean,
  encryptedKey?: string
) {
  return hasInMemorySecretKey && !!encryptedKey;
}

function keyDetailsExistsWalletAlreadyCreatedSoPreventOnboarding(keyDetails: unknown) {
  return !!keyDetails;
}
*/

interface OnboardingGateProps {
  children: ReactNode;
  /** HACK -- Cat21: the page where a wallet takes the place of the stored one. */
  isForRestored?: boolean;
}
export function OnboardingGate({ children, isForRestored = false }: OnboardingGateProps) {
  const door = useWalletDoor();

  // HACK -- Cat21: see `phrase-to-restore.ts`.
  if (isForRestored && phraseToRestore() !== null) return <>{children}</>;

  /* HACK -- Cat21: see `use-wallet-door.ts`. Upstream:
  if (
    (keyDetails?.type === 'software' &&
      hasAlreadyMadeWalletAndPlaintextKeyInMemory(
        hasInMemorySecretKey,
        keyDetails.encryptedSecretKey
      )) ||
    isLedger
  ) {
    return <Navigate to={RouteUrls.Home} />;
  }

  if (keyDetailsExistsWalletAlreadyCreatedSoPreventOnboarding(keyDetails))
    return <Navigate to={RouteUrls.Unlock} />;
  */
  if (door === 'open') return <Navigate to={RouteUrls.Home} />;

  if (door === 'locked') return <ToUnlock />;

  return <>{children}</>;
}
