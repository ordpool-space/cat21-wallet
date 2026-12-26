import { BitcoinError } from '@leather.io/bitcoin';

/** What a build of a send's transaction gave. */
export type BuiltTransaction<T> =
  | { kind: 'built'; tx: T }
  | { kind: 'not-covered' }
  | { kind: 'failed'; error: unknown };

/**
 * Builds a send's transaction. Coins that do not cover it are an answer;
 * every other failure is kept, so the approval can report it.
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

/** What gave another transaction than the one on the screen. */
export type FeeChange = 'coins' | 'rates' | 'both';

interface ApprovalStepArgs<S, T> {
  shown: BuiltTransaction<S>;
  /** The fee rate of the shown transaction. */
  shownRate: number;
  /** The fee rate the send has now; the shown one while the present rates are not known. */
  rate: number;
  /** The shown fee is valid: over the same coins it is signed whatever the rate is now. */
  isValid: boolean;
  /** Builds the transaction at a rate over the account's coins. */
  buildAt(rate: number): BuiltTransaction<T>;
}
type ApprovalStep<S, T> =
  | { step: 'sign'; tx: S }
  | { step: 'show'; next: BuiltTransaction<T>; change: FeeChange };

interface WithHex {
  hex: string;
}

function isSame(one: BuiltTransaction<WithHex>, other: BuiltTransaction<WithHex>) {
  return one.kind === 'built' && other.kind === 'built' && one.tx.hex === other.tx.hex;
}

/**
 * What an approval does: it signs the transaction on the screen only while the
 * account's coins and the rate still give that same transaction. Otherwise the
 * one at the present rate goes on the screen and waits for its own approval.
 */
export function approvalStep<S extends WithHex, T extends WithHex>({
  shown,
  shownRate,
  rate,
  isValid,
  buildAt,
}: ApprovalStepArgs<S, T>): ApprovalStep<S, T> {
  const overCoins = buildAt(shownRate);
  if (isValid && shown.kind === 'built' && isSame(shown, overCoins))
    return { step: 'sign', tx: shown.tx };
  const next = rate === shownRate ? overCoins : buildAt(rate);
  if (shown.kind === 'built' && isSame(shown, next)) return { step: 'sign', tx: shown.tx };
  if (isSame(shown, overCoins)) return { step: 'show', next, change: 'rates' };
  return { step: 'show', next, change: rate === shownRate ? 'coins' : 'both' };
}
