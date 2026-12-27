import { logger } from '@shared/logger';
import type { WorkerAnswer } from '@shared/messages';
import { removeAppendedLists } from '@shared/storage/appended-lists';
import { clearChromeStorage } from '@shared/storage/goes-with-wallet';
import { DAMAGED, StoredWalletError, whileWalletIs } from '@shared/storage/wallet-of-window';

import { dropUndelivered } from '@background/messaging/undelivered-answers';
import { forgetMonitoredAddresses } from '@background/monitors/address-monitor';

const notEnded = 'The stored wallet was not ended';
const forgetting = new Set<() => void>();

/** What `background.ts` itself holds of a wallet goes with it. */
export function forgetWithWallet(forget: () => void) {
  forgetting.add(forget);
}

/** What follows the removal does not undo it. */
function logged(step: Promise<unknown>) {
  step.catch((error: unknown) =>
    // Not the text of the error: it can name what it failed on.
    logger.error('A step after the removal of the wallet failed', {
      error: error instanceof Error ? error.name : typeof error,
    })
  );
}

export async function answering(failure: string, step: () => Promise<void>): Promise<WorkerAnswer> {
  try {
    await step();
    return { result: 'done' };
  } catch (error) {
    logger.error(failure, { error: String(error) });
    return {
      result: 'refused',
      refusal: error instanceof StoredWalletError ? error.refusal : 'unknown',
    };
  }
}

function remove(which: string | null | typeof DAMAGED): Promise<WorkerAnswer> {
  return answering(notEnded, async () => {
    await clearChromeStorage(which);
    forgetMonitoredAddresses();
    for (const forget of forgetting) forget();
    logged(dropUndelivered());
    logged(removeAppendedLists());
  });
}

/**
 * Removes the wallet a window names, while it is the stored one. The service worker does
 * it, so the wallet is gone also when that window closes in the same moment. The answer
 * waits for the storage alone: a site whose page was left takes its last answer when it can.
 */
export function removeWallet(walletId: string | null): Promise<WorkerAnswer> {
  return remove(walletId);
}

/**
 * Removes the stored wallet if it is damaged. A window that asks has no name for it, and what
 * the window saw does not count: the storage is read again in the step that removes.
 */
export function removeDamagedWallet(): Promise<WorkerAnswer> {
  return remove(DAMAGED);
}

/**
 * For a window that is about to store another wallet in place of the one it names: the
 * open requests, the watched addresses and the orderbook sessions of that one end first.
 */
export function endWalletUse(walletId: string | null): Promise<WorkerAnswer> {
  return answering(notEnded, async () => {
    await whileWalletIs(walletId, () => Promise.resolve());
    forgetMonitoredAddresses();
    for (const forget of forgetting) forget();
    await dropUndelivered();
  });
}
