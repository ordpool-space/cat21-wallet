import { useEffect, useSyncExternalStore } from 'react';

import { Callout } from '@leather.io/ui';

import {
  isWithoutStoredId,
  storeMissingId,
  subscribeToStoredId,
} from '@shared/storage/wallet-of-window';

import { storageRefusesNotice } from '@app/common/wallet-change-texts';

const TRY_AGAIN_MS = 5_000;

/** Goes as soon as the storage takes the id of the wallet, which is tried while it is shown. */
export function StorageRefusesNotice() {
  const isRefusing = useSyncExternalStore(subscribeToStoredId, isWithoutStoredId);
  useEffect(() => {
    if (!isRefusing) return;
    // A try that fails changes nothing: the notice stays, and says it.
    const timer = setInterval(() => void storeMissingId().catch(() => undefined), TRY_AGAIN_MS);
    return () => clearInterval(timer);
  }, [isRefusing]);
  if (!isRefusing) return null;
  return (
    <Callout
      data-testid="storage-refuses"
      role="alert"
      title={storageRefusesNotice}
      variant="warning"
    />
  );
}
