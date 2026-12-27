/**
 * What this window has to say once it compared the stored wallet with its second copy: why it
 * stopped, or what stands beside the wallet it opened. Nothing of it is stored.
 */
import type { StopReason } from './compare-stored-wallet';

export interface StartOutcome {
  /** Why the window opens no wallet, `null` when it does. */
  stop: StopReason | null;
  /** The stored wallet it stopped for, or the one a notice is of. */
  walletId: string | null;
  /** The wallet opened, and nobody could read its copy. */
  isCopyUnread: boolean;
  /** The wallet was brought back from its copy, and nobody closed that notice yet. */
  hasComeBack: boolean;
  /**
   * The storage failed or gave no answer before the two were compared, so nobody knows whether
   * the wallet may open. No window opens it, and nobody signs with it, before a comparison.
   */
  isNotCompared: boolean;
}

export const nothingToSay: StartOutcome = {
  stop: null,
  walletId: null,
  isCopyUnread: false,
  hasComeBack: false,
  isNotCompared: false,
};

let outcome = nothingToSay;
const listeners = new Set<() => void>();

export function startOutcome() {
  return outcome;
}

export function subscribeToStartOutcome(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function tellStartOutcome(next: StartOutcome) {
  outcome = next;
  for (const listener of [...listeners]) listener();
}

let isWalletExpected = true;
const goesOn = Promise.withResolvers<void>();

/** The person ticked that they have no wallet here, or have its Secret Key. */
export function goOnWithoutWallet() {
  isWalletExpected = false;
  tellStartOutcome(nothingToSay);
  goesOn.resolve();
}

/** Whether the person said so in this window. */
export function isSaidToHaveNoWallet() {
  return !isWalletExpected;
}

export function whenGoingOnWithoutWallet() {
  return goesOn.promise;
}
