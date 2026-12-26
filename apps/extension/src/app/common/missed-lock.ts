/**
 * A window can miss that the wallet was locked, and finds out when it is about to sign. It may
 * not use its keys any more, so the password page takes the place of what is open and says why.
 */
let reason: string | null = null;
const listeners = new Set<() => void>();

function tell() {
  for (const listener of [...listeners]) listener();
}

/** Called with the sentence for the person. */
export function noteMissedLock(text: string) {
  reason = text;
  tell();
}

export function endMissedLock() {
  if (reason === null) return;
  reason = null;
  tell();
}

/** Why the password is asked, null when there is nothing to say. */
export function missedLockReason() {
  return reason;
}

export function subscribeToMissedLock(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
