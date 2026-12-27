import { useState } from 'react';

import { Button } from '@leather.io/ui';

import { logger } from '@shared/logger';
import { StoredWalletError } from '@shared/storage/wallet-of-window';

import { askToRemoveDamagedWallet, askToRemoveWallet } from '@app/common/ask-worker';
import { reloadWindow } from '@app/common/reload-window';
import { removalFailedText } from '@app/common/wallet-change-texts';
import { SignOutSheet } from '@app/features/settings/sign-out/sign-out';
import type { WalletType } from '@app/store/common/wallet-type.selectors';

interface RemoveNotOpenedWalletProps {
  label: string;
  walletType: WalletType;
  /** Has the service worker remove it, while it is still the one that is stored. */
  remove(): Promise<void>;
}
/**
 * The way out for a stored wallet this window does not open: the confirmation every sign-out
 * has. When another one is stored by then it is not removed, and the window loads again.
 */
function RemoveNotOpenedWallet({ label, walletType, remove }: RemoveNotOpenedWalletProps) {
  const [isShowing, setIsShowing] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function removeAndReload() {
    setIsBusy(true);
    setFailure(null);
    try {
      await remove();
    } catch (error) {
      logger.error('The stored wallet was not removed', { error: String(error) });
      if (!(error instanceof StoredWalletError && error.refusal === 'changed')) {
        setFailure(removalFailedText(error));
        setIsBusy(false);
        return;
      }
    }
    reloadWindow();
  }

  return (
    <>
      <Button onClick={() => setIsShowing(true)} variant="outline">
        {label}
      </Button>
      {isShowing && (
        <SignOutSheet
          isShowing
          onUserDeleteWallet={() => void removeAndReload()}
          onClose={() => setIsShowing(false)}
          isBusy={isBusy}
          failure={failure}
          walletType={walletType}
        />
      )}
    </>
  );
}

/** A wallet that turns out to be whole is not removed. */
export function SignOutOfDamagedWallet() {
  // Only a wallet with a Secret Key can be damaged.
  return (
    <RemoveNotOpenedWallet
      label="Sign out"
      walletType="software"
      remove={askToRemoveDamagedWallet}
    />
  );
}

interface RemoveStoppedWalletProps {
  walletId: string | null;
  walletType: WalletType;
}
/** For a whole wallet beside which the start stopped (`stopped-start.tsx`). */
export function RemoveStoppedWallet({ walletId, walletType }: RemoveStoppedWalletProps) {
  return (
    <RemoveNotOpenedWallet
      label="Remove wallet"
      walletType={walletType}
      remove={() => askToRemoveWallet(walletId)}
    />
  );
}
