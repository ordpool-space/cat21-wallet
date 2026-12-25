import { SPEND_LEDGER_KEY } from './spend-ledger-key';
import { UNLOCKED_KEY, UNLOCK_ID_KEY } from './unlocked-key';
import { removeStoredWallet } from './wallet-of-window';

/**
 * Removes the wallet `walletId` names (`walletIdOf`), with everything else in the local
 * storage but the agent's spend ledger: a cleared total would let the same Secret Key,
 * restored the same day, start its daily cap at zero.
 */
export function clearChromeStorage(walletId: string | null) {
  return removeStoredWallet(walletId, {
    keep: [SPEND_LEDGER_KEY],
    session: ['encryptionKey', UNLOCKED_KEY, UNLOCK_ID_KEY],
  });
}
