import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { FEE_RATE_INPUT_MAX_SAT_PER_VBYTE } from 'ordpool-sdk/core';

import type { HighFee } from './psbt-signing.types';

/** A fee is very high above both: this many times the fastest present rate, and from this amount on. */
export const highFeeFrom = { timesFastestRate: 10, sats: 20_000n };

export const highFeeCopy = {
  warning: (amount: string, times: number | null) =>
    times === null
      ? `The fee is very high: ${amount}.`
      : `The fee is very high: ${amount}, about ${times.toLocaleString('en-US')} times what a fast confirmation costs right now.`,
  consent: 'I want to pay this fee.',
};

interface PaidFee {
  /** The whole fee of the transaction, whoever pays it. */
  fee: bigint;
  vsize: number;
  /** In sat/vB, or `null` when no present one is known. */
  fastestRate: number | null;
}

/** Without a present rate the highest rate a person can enter in this wallet is the limit. */
export function isVeryHigh({ fee, vsize, fastestRate }: PaidFee): boolean {
  const limit =
    fastestRate === null
      ? FEE_RATE_INPUT_MAX_SAT_PER_VBYTE
      : highFeeFrom.timesFastestRate * fastestRate;
  return fee >= highFeeFrom.sats && Number(fee) / vsize > limit;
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

/** How many times the fastest present rate a fee is, or `null` without one. */
export function timesFastest({ fee, vsize, fastestRate }: PaidFee): number | null {
  return fastestRate === null ? null : Math.round(Number(fee) / vsize / fastestRate);
}
