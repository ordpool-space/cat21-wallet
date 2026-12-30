/**
 * The two lists in the local storage that every window and the service worker add to. The
 * storage cannot append, so adding is a read and a write, and one that began before a
 * removal would put the whole list back. Each of these steps has its turn, under a lock of
 * its own that is never asked for inside another one.
 */
import { hasLostWallet } from './wallet-of-window';

export const LOGS_KEY = 'logs';
export const ANALYTICS_QUEUE_KEY = 'backgroundAnalyticsRequests';

async function inTurn<T>(step: () => Promise<T>): Promise<T> {
  return await navigator.locks.request('cat21-appended-lists', step);
}

/**
 * Adds to a list. A window that heard its wallet is not the stored one any more adds
 * nothing. The state itself is not read for each line. A change that gives `null` leaves the
 * list as it is, and nothing is written.
 */
export function changeList(
  key: typeof LOGS_KEY | typeof ANALYTICS_QUEUE_KEY,
  change: (list: unknown) => unknown[] | null
): Promise<void> {
  return inTurn(async () => {
    const stored = await chrome.storage.local.get(key);
    if (hasLostWallet()) return;
    const list = change(stored[key]);
    if (list) await chrome.storage.local.set({ [key]: list });
  });
}

/** Hands a list out once and empties it. A window with another wallet gets nothing of it. */
export function takeList(key: typeof ANALYTICS_QUEUE_KEY): Promise<unknown> {
  return inTurn(async () => {
    const stored = await chrome.storage.local.get(key);
    if (hasLostWallet()) return undefined;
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
