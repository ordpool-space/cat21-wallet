import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { FEE_RATE_INPUT_MAX_SAT_PER_VBYTE } from 'ordpool-sdk/core';

import type { FeeAtSize, PossibleTransaction, PossibleTransactions } from './possible-transactions';
import type {
  FastestRate,
  HighFee,
  HighFeeComparison,
  HighFeeSentence,
} from './psbt-signing.types';
import type { Vsize } from './transaction-size';

/**
 * A fee is very high from this amount on, when its rate is also above this many
 * times the fastest one or, while none is known, above this one in sat/vB.
 */
export const highFeeFrom = { timesFastestRate: 10, satsPerVbyteWithoutRate: 200, sats: 20_000n };

export const highFeeCopy = {
  warning(amount: string, { comparison, isNamed }: Omit<HighFeeSentence, 'fee'>) {
    const fee = isNamed ? 'The fee the request names' : 'The fee';
    switch (comparison) {
      case 'size-not-checked':
        return `The fee may be very high: ${amount}. The size of this transaction could not be checked.`;
      case 'other-is-high':
        return `The fee may be very high: up to ${amount}.`;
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

/** Whether one of the transactions between these can have a very high fee. */
function canBeVeryHigh(growing: FeeAtSize[], limit: number): boolean {
  const from = Number(highFeeFrom.sats);
  return growing.some(({ fee, vsize }, at) => {
    if (fee < from) return false;
    if (fee / vsize > limit) return true;
    const before = growing[at - 1];
    if (!before || before.fee >= from) return false;
    // The rate falls towards this one, so it is highest where the fee is just high enough.
    const share = (from - before.fee) / (fee - before.fee);
    return from / (before.vsize + share * (vsize - before.vsize)) > limit;
  });
}

/** The highest fee others can make of a request, and the size it is measured with. */
interface HighestFee extends PossibleTransaction {
  /** The size at which this fee is very high, the stated one first; `null` when only another one is. */
  highAt: keyof Vsize | null;
}

/**
 * The highest fee of a request as it is and as our signatures allow it, or `null`
 * when nothing our signatures allow can have a very high one. The highest can be a
 * usual one for its size; it is still what a person agrees to. The dialog and the
 * signer both ask here.
 */
export function veryHighFeeOf(
  { highest, growing, request }: PossibleTransactions,
  fastestRate: FastestRate | null
): HighestFee | null {
  const limit = limitFor(fastestRate);
  function measured(transaction: PossibleTransaction): HighestFee {
    const { fee, vsize } = transaction;
    function isVeryHighAt(size: keyof Vsize): boolean {
      return fee >= highFeeFrom.sats && Number(fee) / vsize[size] > limit;
    }
    const sizes = ['stated', 'least'] as const;
    return { ...transaction, highAt: sizes.find(isVeryHighAt) ?? null };
  }
  const allowed = highest.map(measured);
  if (
    allowed.every(({ highAt }) => highAt === null) &&
    !growing.some(line => canBeVeryHigh(line, limit))
  ) {
    return null;
  }
  const all = [...allowed, measured(request)];
  const most = all.reduce((most, { fee }) => (fee > most ? fee : most), 0n);
  const same = all.filter(({ fee }) => fee === most);
  return (
    same.find(({ areOutputsOpen }) => areOutputsOpen) ??
    same.find(({ highAt }) => highAt === 'stated') ??
    same.find(({ highAt }) => highAt === 'least') ??
    same[0]
  );
}

function compareWithFastest(
  { areOutputsOpen, fee, highAt, vsize }: HighestFee,
  fastestRate: FastestRate | null,
  isReading: boolean
): HighFeeComparison {
  if (areOutputsOpen) return 'outputs-open';
  if (highAt === null) return 'other-is-high';
  if (highAt === 'least') return 'size-not-checked';
  if (fastestRate?.isPresent) {
    return Math.round(Number(fee) / vsize.stated / fastestRate.satsPerVbyte);
  }
  return isReading ? 'reading' : 'no-rate';
}

interface HighFeeArgs {
  /** The request as it was sent. */
  psbtHex: string;
  /** `null` while nothing says how high the fee is. */
  possible: PossibleTransactions | null;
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
  const high = possible && veryHighFeeOf(possible, fastestRate);
  if (!high) return null;
  const { fee } = high;
  const comparison = compareWithFastest(high, fastestRate, isReading);
  const statement = JSON.stringify(['high-fee', psbtHex, fee.toString(), isNamed, comparison]);
  return { fee, isNamed, comparison, token: bytesToHex(sha256(utf8ToBytes(statement))) };
}
