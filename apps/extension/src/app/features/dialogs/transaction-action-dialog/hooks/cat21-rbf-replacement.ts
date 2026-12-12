import * as btc from '@scure/btc-signer';

/**
 * The Cat21 invariants of an RBF fee bump (WAL HARD RULE #1), kept out of the
 * upstream `useBtcIncreaseFee` hook so they are unit-testable on their own.
 *
 * A replacement must carry the original transaction's nLockTime: for an
 * unconfirmed CAT-21 mint the locktime IS the cat (a mint is a cat iff
 * `locktime == 21`), so a replacement with lockTime 0 kills it. A plain Bitcoin
 * RBF builds its replacement with lockTime 0; these keep the original's.
 */

/**
 * The input sequence of every replacement input: it signals RBF (BIP125,
 * <= 0xfffffffd), carries the BIP68 disable flag (bit 31), so no relative lock
 * holds the replacement back, and stays below 0xffffffff, so consensus
 * enforces the transaction's nLockTime.
 */
const REPLACEMENT_INPUT_SEQUENCE = 0xfffffffd;

/** A new, empty replacement transaction carrying the original's nLockTime. */
export function createLocktimePreservingReplacement(originalLocktime: number): btc.Transaction {
  return new btc.Transaction({ lockTime: originalLocktime });
}

/** The input sequence of every replacement input (see REPLACEMENT_INPUT_SEQUENCE). */
export function replacementInputSequence(): number {
  return REPLACEMENT_INPUT_SEQUENCE;
}

/** Refuse to sign a replacement whose nLockTime differs from the original's. */
export function assertReplacementKeepsLocktime(
  replacement: btc.Transaction,
  originalLocktime: number
): void {
  if (replacement.lockTime !== originalLocktime) {
    throw new Error(
      `Replacement tx locktime ${replacement.lockTime} does not match original ` +
        `${originalLocktime}. Refusing to sign: it would kill any cat the ` +
        'original mints.'
    );
  }
}
