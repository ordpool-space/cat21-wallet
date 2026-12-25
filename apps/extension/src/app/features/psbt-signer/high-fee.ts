import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { FEE_RATE_INPUT_MAX_SAT_PER_VBYTE } from 'ordpool-sdk/core';

import type { PossibleTransaction } from './possible-transactions';
import type { FastestRate, HighFee } from './psbt-signing.types';

/**
 * A fee is very high from this amount on, when its rate is also above this many
 * times the fastest one or, while none is known, above this one in sat/vB.
 */
export const highFeeFrom = { timesFastestRate: 10, satsPerVbyteWithoutRate: 200, sats: 20_000n };

/**
 * What a fee is compared with in words: how many times the fastest present rate
 * it is, that one is being read, or that none could be. `size-not-checked`: the
 * fee is very high only when the transaction can be smaller than the request states.
 * `outputs-open`: it is not the fee of the request but what others can make of it.
 */
type HighFeeComparison = number | 'reading' | 'no-rate' | 'size-not-checked' | 'outputs-open';

/** What the dialog says about a very high fee, except for its price in fiat. */
export interface HighFeeSentence {
  fee: bigint;
  /** Only the request says how high the fee is. */
  isNamed: boolean;
  comparison: HighFeeComparison;
}

export const highFeeCopy = {
  warning(amount: string, { comparison, isNamed }: Omit<HighFeeSentence, 'fee'>) {
    const fee = isNamed ? 'The fee the request names' : 'The fee';
    switch (comparison) {
      case 'size-not-checked':
        return `The fee may be very high: ${amount}. The size of this transaction could not be checked.`;
      case 'outputs-open':
        return `Up to ${amount} of your coins could go to the fee: this signature does not fix all outputs.`;
      case 'no-rate':
        return `${fee} is very high: ${amount}. The current fee rate could not be read.`;
      case 'reading':
        return `${fee} is very high: ${amount}.`;
      default:
        return `${fee} is very high: ${amount}, about ${comparison.toLocaleString('en-US')} times what a fast confirmation costs right now.`;
    }
  },
  consent: 'I want to pay this fee.',
};

/**
 * The rate above which a fee is very high, in sat/vB. With a rate that is not the
 * present one it is at most the highest one a person can enter in this wallet.
 * `null`: none is known.
 */
function limitFor(fastestRate: FastestRate | null): number {
  if (fastestRate === null) return highFeeFrom.satsPerVbyteWithoutRate;
  const limit = highFeeFrom.timesFastestRate * fastestRate.satsPerVbyte;
  return fastestRate.isPresent ? limit : Math.min(limit, FEE_RATE_INPUT_MAX_SAT_PER_VBYTE);
}

/** The very high fee our signatures allow, and the size it is measured with. */
interface VeryHighFee extends Pick<PossibleTransaction, 'fee' | 'areOutputsOpen'> {
  vsize: number;
  /** It is very high at the size the request states too, and not only at the smallest one. */
  isAtStatedSize: boolean;
}

/**
 * The highest fee that is very high in one of the transactions our signatures fit,
 * or `null` when none is. One that is so at the stated size comes before one that
 * is so only at the smallest. The dialog and the signer both ask here.
 */
export function veryHighFeeOf(
  possible: PossibleTransaction[],
  fastestRate: FastestRate | null
): VeryHighFee | null {
  const limit = limitFor(fastestRate);
  function highestAt(size: 'least' | 'stated'): VeryHighFee | null {
    const [highest] = possible
      .map(({ vsize, ...transaction }) => ({
        ...transaction,
        vsize: vsize[size],
        isAtStatedSize: size === 'stated',
      }))
      .filter(({ fee, vsize }) => fee >= highFeeFrom.sats && Number(fee) / vsize > limit)
      .sort((a, b) => Number(b.fee - a.fee));
    return highest ?? null;
  }
  return highestAt('stated') ?? highestAt('least');
}

function compareWithFastest(
  { areOutputsOpen, fee, isAtStatedSize, vsize }: VeryHighFee,
  fastestRate: FastestRate | null,
  isReading: boolean
): HighFeeComparison {
  if (areOutputsOpen) return 'outputs-open';
  if (!isAtStatedSize) return 'size-not-checked';
  if (fastestRate?.isPresent) return Math.round(Number(fee) / vsize / fastestRate.satsPerVbyte);
  return isReading ? 'reading' : 'no-rate';
}

interface HighFeeArgs {
  /** The request as it was sent. */
  psbtHex: string;
  possible: PossibleTransaction[];
  fastestRate: FastestRate | null;
  /** The present rate is still asked for. */
  isReading: boolean;
  isNamed: boolean;
}

/**
 * The box for a very high fee, or `null` when it is not very high. The token names
 * this very request and this very sentence, so a tick is for what stood beside it.
 */
export function highFeeOf({
  psbtHex,
  possible,
  fastestRate,
  isReading,
  isNamed,
}: HighFeeArgs): HighFee | null {
  const high = veryHighFeeOf(possible, fastestRate);
  if (!high) return null;
  const { fee } = high;
  const comparison = compareWithFastest(high, fastestRate, isReading);
  const statement = JSON.stringify(['high-fee', psbtHex, fee.toString(), isNamed, comparison]);
  return { fee, isNamed, comparison, token: bytesToHex(sha256(utf8ToBytes(statement))) };
}
