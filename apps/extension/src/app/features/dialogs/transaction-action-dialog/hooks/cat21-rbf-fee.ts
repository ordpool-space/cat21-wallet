import {
  BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE,
  checkReplacementFee,
  feeSatsAtRate,
  formatSatAmount,
  isRelayableFeeRate,
  minReplacementFeeSats,
} from 'ordpool-sdk/core';

import { parseDecimalInput } from '@app/common/decimal-input';

/**
 * The fee rules of an RBF replacement (the increase-fee dialog), decided
 * purely so they are unit-tested. The arithmetic is the SDK's: `feeSatsAtRate`
 * (a fee in sats is rounded up, so the paid rate is never below the chosen
 * one), `isRelayableFeeRate` (fractional rates from the minimum relay fee up)
 * and `checkReplacementFee` (Bitcoin Core's replacement rules: a fee above the
 * original's, an increase that pays the incremental relay fee for the new
 * size, a fee rate above the original's).
 *
 * The replacement spends the same inputs into the same outputs and takes the
 * fee increase from its change output, so its size is the original's and the
 * increase can only come out of that change.
 */

/**
 * The vsize the replacement fee is computed for: the original's, as its bytes
 * give it (`weight / 4`, rounded up), plus room for longer
 * signatures. The replacement is signed again, and an ECDSA signature in a
 * witness can come out up to two bytes longer than the one it replaces (a DER
 * encoding of 71 to 73 bytes), which is half a vbyte per input; a Schnorr
 * signature has one fixed length. Sizing for that keeps the paid rate at or
 * above the chosen one.
 */
export function replacementVsize(originalWeight: number, inputCount: number): number {
  return Math.ceil(originalWeight / 4) + Math.ceil(inputCount / 2);
}

/**
 * The replacement's fee in whole sats at `feeRate`, rounded up.
 *
 * @knipignore -- used in this file; exported for its spec.
 */
export function replacementFeeSats(vsize: number, feeRate: number): number {
  return feeSatsAtRate(vsize, feeRate);
}

/** The change output the fee increase comes out of, or null when there is no single one. */
interface ReplacementChange {
  valueSats: number;
  /** Below this the output is dust and the node refuses the transaction. */
  dustFloorSats: number;
}

interface ReplacementFeeRateCheck {
  feeRate: number;
  /** The fee the transaction being replaced pays itself, in sats, without its descendants. */
  originalFeeSats: number;
  /**
   * The summed fee of its unconfirmed descendants (`readUnconfirmedDescendants`),
   * which the replacement evicts and so must pay too (BIP125 rules 3 and 4).
   */
  descendantFeeSats: number;
  /** The vsize of the transaction being replaced. */
  originalVsize: number;
  /** The vsize of the replacement (`replacementVsize`). */
  replacementVsize: number;
  /** The highest recommended fee rate, or null while fee rates are unknown. */
  highestRecommendedRate: number | null;
  /** How many times the highest recommended fee a replacement may pay. */
  maxFeeMultiplier: number;
  change: ReplacementChange | null;
}

/** No rate can replace the transaction: its change cannot pay even the lowest replacement fee. */
const CHANGE_TOO_SMALL =
  'Insufficient funds. The change of this transaction does not cover a higher fee.';

/**
 * Why a fee rate cannot replace the transaction, as the sentence the form
 * shows, or null when it can. Every comparison is in sats of the fee the
 * replacement pays at that rate.
 *
 * @knipignore -- used in this file; exported for its spec.
 */
export function replacementFeeRateError(check: ReplacementFeeRateCheck): string | null {
  const { feeRate } = check;
  if (!isRelayableFeeRate(feeRate)) {
    return `Fee rate must be at least ${BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE} sat/vB`;
  }
  if (check.change == null) {
    return 'This transaction has no single change output to pay a higher fee from.';
  }
  const feeSats = replacementFeeSats(check.replacementVsize, feeRate);
  const highestFeeSats =
    check.highestRecommendedRate == null
      ? null
      : replacementFeeSats(
          check.replacementVsize,
          check.highestRecommendedRate * check.maxFeeMultiplier
        );
  const replacement = {
    originalFeeSats: check.originalFeeSats,
    descendantFeeSats: check.descendantFeeSats,
    originalVsize: check.originalVsize,
    replacementVsize: check.replacementVsize,
  };
  // When Core's minimum is above the limit, no rate passes both: say so, never
  // "too low" for a fee the limit would then refuse as "too high".
  const minimumFeeSats = minReplacementFeeSats(replacement);
  if (highestFeeSats != null && minimumFeeSats > highestFeeSats) {
    return `This transaction cannot be replaced within the fee limit: replacing it needs at least ${formatSatAmount(minimumFeeSats)}, and the limit is ${formatSatAmount(highestFeeSats)} (${check.maxFeeMultiplier} times the highest recommended fee rate).`;
  }
  // The change pays the increase over the original's own fee; the descendants'
  // fees come from their own inputs.
  const mostTheChangePays =
    check.originalFeeSats + check.change.valueSats - check.change.dustFloorSats;
  if (minimumFeeSats > mostTheChangePays) return CHANGE_TOO_SMALL;
  // Core's rules: 3 and 4 count the original's fee plus its descendants'; the
  // rate rule compares against the original's own fee and vsize only.
  const rules = checkReplacementFee({ ...replacement, replacementFeeSats: feeSats });
  if (!rules.ok) {
    return `This fee is too low to replace the transaction. It needs at least ${formatSatAmount(rules.minimumFeeSats)}.`;
  }
  if (highestFeeSats != null && feeSats > highestFeeSats) return 'Fee is too high';
  // A change below its dust floor is no output a node relays, and the wallet
  // does not leave it out of the replacement either: the rate is refused.
  if (feeSats > mostTheChangePays) {
    return 'Fee is too high: the change in this transaction cannot pay it.';
  }
  return null;
}

/** Why the text of the fee-rate field is no number, or null when it is one. */
function feeRateTextError(typed: string): string | null {
  if (typed.trim() === '') return 'Fee is required';
  if (parseDecimalInput(typed) !== null) return null;
  return 'Enter the fee rate with a point, for example 2.5.';
}

/** What the dialog says while the inputs of the transaction are checked. */
export const checkingInputs = 'Checking the coins of this transaction…';

/** Why the last Submit signed nothing although nothing forbids the replacement. */
export type HeldBack = 'fee-changed' | 'evicts-more';

/** The fee the replacement pays at a typed rate, or why it cannot be replaced at it. */
export type ReplacementQuote = { feeSats: number; error: null } | { feeSats: null; error: string };

/**
 * The one answer the dialog shows and the signature uses: the fee in sats for
 * the text of the fee-rate field, or the reason there is none.
 */
export function quoteReplacementFee(
  feeRateText: string,
  check: Omit<ReplacementFeeRateCheck, 'feeRate'>
): ReplacementQuote {
  const textError = feeRateTextError(feeRateText);
  if (textError !== null) return { feeSats: null, error: textError };
  const feeRate = Number(feeRateText);
  const error = replacementFeeRateError({ ...check, feeRate });
  if (error !== null) return { feeSats: null, error };
  return { feeSats: replacementFeeSats(check.replacementVsize, feeRate), error: null };
}

/**
 * The lowest fee rate the form can bid as a starting value: the smallest
 * rate, in the 0.001 sat/vB steps a fee rate has (Core counts fee rates in
 * sat/kvB), whose fee meets Core's replacement minimum. The fee in sats is
 * rounded up, so that is the smallest step k with k × vsize above the minimum
 * less one sat.
 */
export function minimumReplacementFeeRate(args: {
  originalFeeSats: number;
  /** The summed fee of the original's unconfirmed descendants. */
  descendantFeeSats: number;
  originalVsize: number;
  replacementVsize: number;
}): number {
  const minimumFeeSats = minReplacementFeeSats({
    originalFeeSats: args.originalFeeSats,
    descendantFeeSats: args.descendantFeeSats,
    originalVsize: args.originalVsize,
    replacementVsize: args.replacementVsize,
  });
  return (Math.floor(((minimumFeeSats - 1) * 1000) / args.replacementVsize) + 1) / 1000;
}
