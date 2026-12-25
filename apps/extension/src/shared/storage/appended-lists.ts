/**
 * The two lists in the local storage that every window and the service worker add to. The
 * storage cannot append, so adding is a read and a write, and one that began before a
 * removal would put the whole list back. Each of these steps has its turn, under a lock of
 * its own that is never asked for inside another one.
 */
import { WALLET_ID_KEY, hasLostWallet, ownWalletId } from './wallet-of-window';

export const LOGS_KEY = 'logs';
export const ANALYTICS_QUEUE_KEY = 'backgroundAnalyticsRequests';

async function inTurn<T>(step: () => Promise<T>): Promise<T> {
  return await navigator.locks.request('cat21-appended-lists', step);
}

/** Whether the lists beside the stored wallet are those of the window that knew `own` as its wallet. */
function isOwnList(own: string | null | undefined, storedId: unknown) {
  if (hasLostWallet()) return false;
  return own === undefined || (storedId ?? null) === own;
}

/** Adds to a list. A window whose wallet is not the stored one any more adds nothing. */
export function changeList(
  key: typeof LOGS_KEY | typeof ANALYTICS_QUEUE_KEY,
  change: (list: unknown) => unknown[]
): Promise<void> {
  const own = ownWalletId();
  return inTurn(async () => {
    const stored = await chrome.storage.local.get([key, WALLET_ID_KEY]);
    if (!isOwnList(own, stored[WALLET_ID_KEY])) return;
    await chrome.storage.local.set({ [key]: change(stored[key]) });
  });
}

/** Hands a list out once and empties it. A window with another wallet gets nothing of it. */
export function takeList(key: typeof ANALYTICS_QUEUE_KEY): Promise<unknown> {
  const own = ownWalletId();
  return inTurn(async () => {
    const stored = await chrome.storage.local.get([key, WALLET_ID_KEY]);
    if (!isOwnList(own, stored[WALLET_ID_KEY])) return undefined;
    const list = stored[key];
    // Emptied with the wallet before: no list.
    if (list === undefined || list === null) return undefined;
    await chrome.storage.local.remove(key);
    return list;
  });
}

/** After the wallet is removed, for a line that was on its way. */
export function removeAppendedLists() {
  return inTurn(() => chrome.storage.local.remove([LOGS_KEY, ANALYTICS_QUEUE_KEY]));
}
