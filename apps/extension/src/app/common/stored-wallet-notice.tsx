import { useState } from 'react';

import { Stack } from 'leather-styles/jsx';

import { Button, Callout } from '@leather.io/ui';

import { logger } from '@shared/logger';
import { holdsWallet, lookAtStoredWallet } from '@shared/storage/wallet-of-window';

import { reloadWindow } from './reload-window';
import { storageUnreadableText, walletThereText } from './wallet-change-texts';

type Stop = 'there' | 'unreadable';

/** Asked before a page makes or restores a wallet: none may be stored, and that has to be known. */
export function useOnlyWithoutWallet() {
  const [stop, setStop] = useState<Stop | null>(null);

  async function isFree() {
    const found = await lookAtStoredWallet().then(
      ({ root }) => (holdsWallet(root) ? 'there' : null),
      (error: unknown) => {
        logger.error('The storage could not be read', { error: String(error) });
        return 'unreadable' as const;
      }
    );
    setStop(found);
    return found === null;
  }

  return { isFree, stop };
}

export function StoredWalletNotice({ stop }: { stop: Stop | null }) {
  if (stop === null) return null;
  return (
    <Stack gap="space.04" role="alert">
      <Callout variant="warning">
        {stop === 'there' ? walletThereText : storageUnreadableText}
      </Callout>
      {stop === 'there' && (
        <Button variant="outline" onClick={reloadWindow}>
          Open it
        </Button>
      )}
    </Stack>
  );
}
