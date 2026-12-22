import { BitcoinError } from '@leather.io/bitcoin';

/** What a build of the request's transaction gave. */
type BuiltTransaction<T> =
  | { kind: 'built'; tx: T }
  | { kind: 'not-covered' }
  | { kind: 'failed'; error: unknown };

/**
 * Builds the request's transaction. Coins that do not cover it are an answer;
 * every other failure is kept, so "Approve" can report it.
 */
export function buildTransaction<T>(generate: () => T | null | undefined): BuiltTransaction<T> {
  try {
    const tx = generate();
    return tx ? { kind: 'built', tx } : { kind: 'not-covered' };
  } catch (error) {
    if (error instanceof BitcoinError && error.message === 'InsufficientFunds')
      return { kind: 'not-covered' };
    return { kind: 'failed', error };
  }
}

/**
 * What "Approve" does: it signs the transaction on the screen only while the
 * account's coins still give that same transaction. Otherwise the new one goes
 * on the screen and waits for its own "Approve".
 */
export function approvalStep<T extends { hex: string }>(
  shown: BuiltTransaction<T>,
  current: BuiltTransaction<T>
): { step: 'sign'; tx: T } | { step: 'show'; next: BuiltTransaction<T> } {
  if (shown.kind === 'built' && current.kind === 'built' && shown.tx.hex === current.tx.hex)
    return { step: 'sign', tx: shown.tx };
  return { step: 'show', next: current };
}
