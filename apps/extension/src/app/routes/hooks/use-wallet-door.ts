import type { RootState } from '@app/store';
import {
  selectHasActiveInMemoryWalletKey,
  useHasActiveInMemoryWalletSecretKey,
} from '@app/store/in-memory-key/in-memory-key.selectors';
import { selectHasLedgerKeys, useHasLedgerKeys } from '@app/store/ledger/ledger.selectors';
import {
  selectActiveSoftwareKey,
  useActiveSoftwareKey,
} from '@app/store/software-keys/software-key.selectors';

/** @knipignore -- pinned by account-gate.spec.ts */
export function shouldNavigateToOnboardingStartPage(currentKeyDetails?: any) {
  return !currentKeyDetails;
}

/** @knipignore -- pinned by account-gate.spec.ts */
export function shouldNavigateToUnlockWalletPage(hasDefaultInMemorySecretKey: boolean) {
  return !hasDefaultInMemorySecretKey;
}

type WalletDoor = 'no wallet' | 'locked' | 'open';

function doorFor(isLedger: boolean, shownKey: unknown, isKeyThere: boolean): WalletDoor {
  // A Ledger is never locked.
  if (isLedger) return 'open';
  if (shouldNavigateToOnboardingStartPage(shownKey)) return 'no wallet';
  return shouldNavigateToUnlockWalletPage(isKeyThere) ? 'locked' : 'open';
}

/**
 * Whether the wallet this window shows is open: its Secret Key is there and belongs to it. The
 * gates and the password page all ask here, so no two of them send the person to and fro.
 */
export function useWalletDoor() {
  const shownKey = useActiveSoftwareKey();
  const isKeyThere = useHasActiveInMemoryWalletSecretKey();
  return doorFor(useHasLedgerKeys(), shownKey, isKeyThere);
}

/** The same for work that goes on after its page is gone. */
export function walletDoorOf(state: RootState) {
  return doorFor(
    selectHasLedgerKeys(state),
    selectActiveSoftwareKey(state),
    selectHasActiveInMemoryWalletKey(state)
  );
}
