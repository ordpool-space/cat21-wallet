import { logger } from '@shared/logger';

import { AGENT_MODE_OFF_KEY, noAgentLimits } from './agent-limits-keys';
import { OWN_SENDS_KEY, SEND_AGAIN_KEY } from './own-sends-keys';
import { SENT_TRANSACTIONS_KEY } from './sent-transactions-key';
import { SPEND_LEDGER_DAMAGED_KEY, SPEND_LEDGER_KEY } from './spend-ledger-key';
import { UNLOCKED_KEY, UNLOCK_ID_KEY, isUnlockOf } from './unlocked-key';
import { lookForSender } from './wallet-look';
import { type DAMAGED, removeLeft, removeStoredWallet, storedWalletId } from './wallet-of-window';

/**
 * Entries that name the wallet they are of: an unfinished send form and an agent's request
 * that is shown, one entry each, the transactions the wallet sent, all in one, and likewise
 * its payments whose outcome is not known, which count by the fingerprint of their account.
 */
const sessionPrefixes = ['form-state-', 'cat21-request-', SENT_TRANSACTIONS_KEY, OWN_SENDS_KEY];
const unlockKeys = ['encryptionKey', UNLOCKED_KEY, UNLOCK_ID_KEY];
// The signed transaction that may be sent again belongs to the unlock.
const sessionKeys = [...unlockKeys, SEND_AGAIN_KEY];

function isWithPrefix(name: string) {
  return sessionPrefixes.some(prefix => name.startsWith(prefix));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * What goes in one step with the wallet. In the local storage that is everything but the
 * agent's spend ledger, and the spending limits begin anew: whatever the state holds of
 * others is not read (`AGENT_LIMITS_MOVED_KEY`). They begin anew with a new wallet too. In
 * the browser session the notes of spent coins stay, for the same wallet restored, and the
 * requests of sites end on their own (`dropUndelivered`), so that each site still hears an
 * answer.
 */
export const goesWithWallet = {
  keep: [SPEND_LEDGER_KEY, SPEND_LEDGER_DAMAGED_KEY],
  isOfSession: (name: string) =>
    sessionKeys.includes(name) || name === AGENT_MODE_OFF_KEY || isWithPrefix(name),
  fresh: noAgentLimits,
  // The wallet goes all the same. Limits that are not there begin with agent mode off.
  whenNotFresh(cause: unknown) {
    logger.error('The spending limits did not begin anew', { error: String(cause) });
  },
  whenLeft(cause: unknown) {
    logger.error('What is left of a removed wallet was not removed', { error: String(cause) });
  },
};

/**
 * The key and the id of the unlock the stored wallet is in, and none of them while it is
 * locked: also when they are of another wallet, or when nobody can say which one is stored.
 */
export async function readUnlock(): Promise<Record<string, unknown>> {
  const entries = await chrome.storage.session.get(unlockKeys);
  if (entries.encryptionKey === undefined) return {};
  // The id comes last: when the entries are of that wallet, it is the one that is stored now.
  const walletId = await storedWalletId().catch(() => null);
  return isUnlockOf(entries[UNLOCK_ID_KEY], walletId) ? entries : {};
}

/** The session as whoever signs in the background reads it. */
export const unlockedSession = {
  async get(key: string): Promise<Record<string, unknown>> {
    const entries = await readUnlock();
    return key in entries ? { [key]: entries[key] } : {};
  },
};

/** When a window starts, and where a wallet is stored that was not there before. It never rejects. */
export function removeLeftOver(): Promise<void> {
  return removeLeft((session, walletId, root) => {
    const isUnlocked = isUnlockOf(session[UNLOCK_ID_KEY], walletId);
    return Object.keys(session).filter(name => {
      if (sessionKeys.includes(name)) return !isUnlocked;
      const entry = session[name];
      // The same words with a new password have another name, and a payment of theirs whose
      // outcome is not known can still go through.
      if (name === OWN_SENDS_KEY) return lookForSender(root, entry) === 'gone';
      return isWithPrefix(name) && isRecord(entry) && entry.walletId !== walletId;
    });
  }).catch(goesWithWallet.whenLeft);
}

/** Removes the wallet `which` names. Only the service worker calls it (`end-wallet.ts`). */
export function clearChromeStorage(which: string | null | typeof DAMAGED) {
  return removeStoredWallet(which, {
    ...goesWithWallet,
    // The wallet goes all the same, with the key that unlocks it. What may stay names the
    // wallet it is of, and is not used for another one.
    ofUnreadableSession() {
      logger.error('The session could not be listed');
      return [...sessionKeys, AGENT_MODE_OFF_KEY, OWN_SENDS_KEY, SENT_TRANSACTIONS_KEY];
    },
  });
}
