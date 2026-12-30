/**
 * Whether the stored state (`persist:root`) is there and cannot be understood. The service
 * worker does not migrate: the state of an older layout is one until a window opened it.
 * What cannot be understood is not "no wallet" and not "no account": whoever reads it
 * refuses.
 */
import { holdsWallet } from '@shared/storage/wallet-of-window';

/** Its message is what an agent reads. A signature has its own sentences. */
export class StateUnreadableError extends Error {
  constructor(options?: { cause: unknown }) {
    super('The wallet could not read its own state: ask the person to open the wallet.', options);
    this.name = 'StateUnreadableError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAccount(value: unknown) {
  return (
    isRecord(value) &&
    typeof value.fingerprint === 'string' &&
    value.fingerprint !== '' &&
    Number.isInteger(value.accountIndex)
  );
}

export function isRootUnreadable(root: unknown): boolean {
  if (root === undefined || root === null) return false;
  if (!isRecord(root)) return true;
  const slices = [root.active, root.networks, root.softwareKeys, root.wallets];
  if (slices.some(slice => slice !== undefined && !isRecord(slice))) return true;
  if (!isRecord(root.active)) return holdsWallet(root);
  return root.active.account !== null && !isAccount(root.active.account);
}

/** Reads the stored state, or rejects with a `StateUnreadableError`. */
export async function readKnownRoot(readRoot: () => Promise<unknown>): Promise<unknown> {
  let root: unknown;
  try {
    root = await readRoot();
  } catch (cause) {
    throw new StateUnreadableError({ cause });
  }
  if (isRootUnreadable(root)) throw new StateUnreadableError();
  return root;
}
