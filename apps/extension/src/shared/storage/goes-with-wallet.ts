import { logger } from '@shared/logger';

import { SPEND_LEDGER_KEY } from './spend-ledger-key';
import { UNLOCKED_KEY, UNLOCK_ID_KEY } from './unlocked-key';
import { removeStoredWallet } from './wallet-of-window';

/** An unfinished send form and an agent's request that is shown, one entry each. */
const sessionPrefixes = ['form-state-', 'cat21-request-'];
const sessionKeys = ['encryptionKey', UNLOCKED_KEY, UNLOCK_ID_KEY];

/**
 * What goes in one step with the wallet. In the local storage that is everything but the
 * agent's spend ledger. In the browser session the notes of spent coins stay, for the same
 * wallet restored, and the requests of sites end on their own (`dropUndelivered`), so that
 * each site still hears an answer.
 */
export const goesWithWallet = {
  keep: [SPEND_LEDGER_KEY],
  isOfSession: (name: string) =>
    sessionKeys.includes(name) || sessionPrefixes.some(prefix => name.startsWith(prefix)),
};

/** Removes the wallet `walletId` names. Only the service worker calls it (`end-wallet.ts`). */
export function clearChromeStorage(walletId: string | null) {
  return removeStoredWallet(walletId, {
    ...goesWithWallet,
    // The wallet goes all the same, with the key that unlocks it. What may stay names the
    // wallet it is of, and is not used for another one.
    ofUnreadableSession() {
      logger.error('The session could not be listed');
      return sessionKeys;
    },
  });
}
