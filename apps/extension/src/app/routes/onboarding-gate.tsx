import { ReactNode } from 'react';
import { Navigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

// HACK -- Cat21: see isForRestored.
import { phraseToRestore } from '@app/common/phrase-to-restore';
import { useHasActiveInMemoryWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import { useHasLedgerKeys } from '@app/store/ledger/ledger.selectors';
import { useActiveSoftwareKey } from '@app/store/software-keys/software-key.selectors';

function hasAlreadyMadeWalletAndPlaintextKeyInMemory(
  hasInMemorySecretKey: boolean,
  encryptedKey?: string
) {
  return hasInMemorySecretKey && !!encryptedKey;
}

function keyDetailsExistsWalletAlreadyCreatedSoPreventOnboarding(keyDetails: unknown) {
  return !!keyDetails;
}

interface OnboardingGateProps {
  children: ReactNode;
  /** HACK -- Cat21: the page where a wallet takes the place of the stored one. */
  isForRestored?: boolean;
}
export function OnboardingGate({ children, isForRestored = false }: OnboardingGateProps) {
  const keyDetails = useActiveSoftwareKey();
  const hasInMemorySecretKey = useHasActiveInMemoryWalletSecretKey();
  const isLedger = useHasLedgerKeys();

  // HACK -- Cat21: see `phrase-to-restore.ts`.
  if (isForRestored && phraseToRestore() !== null) return <>{children}</>;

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

  return <>{children}</>;
}
