import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { FEE_RATE_INPUT_MAX_SAT_PER_VBYTE } from 'ordpool-sdk/core';

import type { FastestRate, HighFee } from './psbt-signing.types';

/**
 * A fee is very high from this amount on, when its rate is also above this many
 * times the fastest one or, while none is known, above this one in sat/vB.
 */
export const highFeeFrom = { timesFastestRate: 10, satsPerVbyteWithoutRate: 200, sats: 20_000n };

/**
 * What a fee is compared with in words: how many times the fastest present rate
 * it is, that one is being read, or that none could be.
 */
export type HighFeeComparison = number | 'reading' | 'no-rate';

const comparisonCopy = {
  reading: '.',
  'no-rate': '. The current fee rate could not be read.',
};

export const highFeeCopy = {
  /** `isNamed`: only the request says how high the fee is. */
  warning(amount: string, isNamed: boolean, comparison: HighFeeComparison) {
    const fee = isNamed ? 'The fee the request names' : 'The fee';
    const end =
      typeof comparison === 'number'
        ? `, about ${comparison.toLocaleString('en-US')} times what a fast confirmation costs right now.`
        : comparisonCopy[comparison];
    return `${fee} is very high: ${amount}${end}`;
  },
  consent: 'I want to pay this fee.',
};

interface PaidFee {
  /** The whole fee of the transaction, whoever pays it. */
  fee: bigint;
  vsize: number;
  /** `null` when none is known. */
  fastestRate: FastestRate | null;
}

/**
 * The rate above which a fee is very high, in sat/vB. With a rate that is not the
 * present one it is at most the highest one a person can enter in this wallet.
 */
function limitFor(fastestRate: FastestRate | null): number {
  if (fastestRate === null) return highFeeFrom.satsPerVbyteWithoutRate;
  const limit = highFeeFrom.timesFastestRate * fastestRate.satsPerVbyte;
  return fastestRate.isPresent ? limit : Math.min(limit, FEE_RATE_INPUT_MAX_SAT_PER_VBYTE);
}

export function isVeryHigh({ fee, vsize, fastestRate }: PaidFee): boolean {
  return fee >= highFeeFrom.sats && Number(fee) / vsize > limitFor(fastestRate);
}

/** The box for a very high fee of this very request, or `null` when it is not very high. */
export function highFeeOf(psbtHex: string, paid: PaidFee): HighFee | null {
  if (!isVeryHigh(paid)) return null;
  const { fee } = paid;
  return {
    fee,
    token: bytesToHex(sha256(utf8ToBytes(JSON.stringify(['high-fee', psbtHex, fee.toString()])))),
  };
}

/** `isReading`: the present rate is still asked for. */
export function compareWithFastest(
  { fee, vsize, fastestRate }: PaidFee,
  isReading: boolean
): HighFeeComparison {
  if (fastestRate?.isPresent) return Math.round(Number(fee) / vsize / fastestRate.satsPerVbyte);
  return isReading ? 'reading' : 'no-rate';
}
