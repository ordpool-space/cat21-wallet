import {
  BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE,
  checkReplacementFee,
  feeSatsAtRate,
  isRelayableFeeRate,
  minReplacementFeeSats,
} from 'ordpool-sdk/core';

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
 * The vsize the replacement fee is computed for: the original's, which
 * electrs reports exactly (`weight / 4`, rounded up), plus room for longer
 * signatures. The replacement is signed again, and an ECDSA signature in a
 * witness can come out up to two bytes longer than the one it replaces (a DER
 * encoding of 71 to 73 bytes), which is half a vbyte per input; a Schnorr
 * signature has one fixed length. Sizing for that keeps the paid rate at or
 * above the chosen one.
 */
export function replacementVsize(originalWeight: number, inputCount: number): number {
  return Math.ceil(originalWeight / 4) + Math.ceil(inputCount / 2);
}

/** The replacement's fee in whole sats at `feeRate`, rounded up. */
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
  /** The fee the transaction being replaced pays, in sats. */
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

/**
 * Why a fee rate cannot replace the transaction, as the sentence the form
 * shows, or null when it can. Every comparison is in sats of the fee the
 * replacement pays at that rate.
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
  // The SDK's documented use with descendants: their fees join the original's
  // (rules 3 and 4); its rate rule then compares against the summed fee over
  // the original's vsize, stricter than Core's, so it can over-pay, never
  // under-pay.
  const rules = checkReplacementFee({
    originalFeeSats: check.originalFeeSats + check.descendantFeeSats,
    originalVsize: check.originalVsize,
    replacementVsize: check.replacementVsize,
    replacementFeeSats: feeSats,
  });
  if (!rules.ok) {
    return `This fee is too low to replace the transaction. It needs at least ${rules.minimumFeeSats} sats.`;
  }
  if (check.highestRecommendedRate != null) {
    const highestFeeSats = replacementFeeSats(
      check.replacementVsize,
      check.highestRecommendedRate * check.maxFeeMultiplier
    );
    if (feeSats > highestFeeSats) return 'Fee is too high';
  }
  // The change pays the increase over the original's own fee; the descendants'
  // fees come from their own inputs.
  const changeLeft = check.change.valueSats - (feeSats - check.originalFeeSats);
  if (changeLeft < check.change.dustFloorSats) {
    return 'Fee is too high: the change in this transaction cannot pay it.';
  }
  return null;
}

/**
 * The lowest fee rate the form can offer as a starting value: the smallest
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
    originalFeeSats: args.originalFeeSats + args.descendantFeeSats,
    originalVsize: args.originalVsize,
    replacementVsize: args.replacementVsize,
  });
  return (Math.floor(((minimumFeeSats - 1) * 1000) / args.replacementVsize) + 1) / 1000;
}
