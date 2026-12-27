import { useEffect, useState } from 'react';

import { logger } from '@shared/logger';
import { migrations } from '@shared/storage/migrations/migrations';
import { copiedWalletOf } from '@shared/storage/wallet-copy';
import { STATE_VERSION, ledgerId, lookAtStoredWallet } from '@shared/storage/wallet-of-window';

type Migrated = Parameters<typeof migrations>[0];

function isState(root: unknown): root is Migrated {
  return typeof root === 'object' && root !== null;
}

/** The encrypted Secret Keys of a state, also of one in an older layout. */
async function secretKeysIn(root: unknown) {
  const today = copiedWalletOf(root);
  if (today !== null || !isState(root)) return today;
  return copiedWalletOf(await migrations(root, STATE_VERSION));
}

interface WholeWallet {
  id: string | null;
  isLedger: boolean;
  /** `null` when it has none that can be read here. */
  secretKeys: ReturnType<typeof copiedWalletOf>;
}

/**
 * The stored wallet for a window that opened none, read once for the page. `reading` until it is
 * there, and `null` when none can be read or named.
 */
export function useWholeStoredWallet() {
  const [wallet, setWallet] = useState<WholeWallet | 'reading' | null>('reading');
  useEffect(() => {
    let isShown = true;
    async function look() {
      const { root, id } = await lookAtStoredWallet();
      const secretKeys = await secretKeysIn(root);
      if (isShown) setWallet({ id, isLedger: id === ledgerId, secretKeys });
    }
    look().catch((error: unknown) => {
      // Not the text of the error: it can name what it failed on.
      logger.error('The stored wallet could not be shown', {
        error: error instanceof Error ? error.name : typeof error,
      });
      if (isShown) setWallet(null);
    });
    return () => {
      isShown = false;
    };
  }, []);
  return wallet;
}
