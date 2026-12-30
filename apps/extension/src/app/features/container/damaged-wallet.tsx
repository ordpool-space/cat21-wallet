import { useState } from 'react';

import { Button } from '@leather.io/ui';

import { logger } from '@shared/logger';
import { StoredWalletError } from '@shared/storage/wallet-of-window';

import { askToRemoveDamagedWallet } from '@app/common/ask-worker';
import { reloadWindow } from '@app/common/reload-window';
import { removalFailedText } from '@app/common/wallet-change-texts';
import { SignOutSheet } from '@app/features/settings/sign-out/sign-out';

/**
 * The way out for a stored wallet that is damaged: the confirmation every sign-out has. A
 * wallet that turns out to be another one, or whole, is not removed, and the window opens it.
 */
export function SignOutOfDamagedWallet() {
  const [isShowing, setIsShowing] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function removeAndReload() {
    setIsBusy(true);
    setFailure(null);
    try {
      await askToRemoveDamagedWallet();
    } catch (error) {
      logger.error('The damaged wallet was not removed', { error: String(error) });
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
        Sign out
      </Button>
      {isShowing && (
        <SignOutSheet
          isShowing
          onUserDeleteWallet={() => void removeAndReload()}
          onClose={() => setIsShowing(false)}
          isBusy={isBusy}
          failure={failure}
          // Only a wallet with a Secret Key can be damaged.
          walletType="software"
        />
      )}
    </>
  );
}
