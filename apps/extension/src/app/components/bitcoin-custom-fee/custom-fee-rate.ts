import { BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE, isRelayableFeeRate } from 'ordpool-sdk/core';
import * as yup from 'yup';

/** A typed fee rate is at most this many times the network's high rate. */
export const MAX_FEE_RATE_MULTIPLIER = 50;

/** What the screens say while the network's fee rates are not known. */
export const feeRatesUnknown = {
  /** In place of the low, standard and high options. */
  options: 'The current fee rates could not be loaded. This window tries again by itself.',
  /** Below a typed rate. */
  typed:
    'The current fee rates could not be loaded, so a custom fee cannot be checked. Try again in a moment.',
};

/**
 * The rule for a typed fee rate, for the send form and for `sendTransfer`: from
 * the minimum relay fee up (SDK `isRelayableFeeRate`), to at most
 * `MAX_FEE_RATE_MULTIPLIER` times the network's high rate. Without a high rate
 * there is no bound to check against, so every rate is refused.
 */
export function customFeeRateSchema(highRate: number | null) {
  return (
    yup
      .number()
      // The number the send uses. The reading of yup itself drops the spaces in "1 000".
      .transform((value: number, typed: unknown) =>
        typeof typed === 'string' ? Number(typed.trim() || NaN) : value
      )
      .typeError('Fee is required')
      .required('Fee is required')
      .test({
        message: `Fee rate must be at least ${BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE} sat/vB`,
        test: value => isRelayableFeeRate(value),
      })
      .test({
        message: highRate == null ? feeRatesUnknown.typed : 'Fee is too high',
        test: value => highRate != null && value <= highRate * MAX_FEE_RATE_MULTIPLIER,
      })
  );
}

/** Why a typed rate is not taken, or null when it is. */
export function customFeeRateError(rate: string, highRate: number | null): string | null {
  if (highRate == null) return feeRatesUnknown.typed;
  try {
    customFeeRateSchema(highRate).validateSync(rate);
    return null;
  } catch (error) {
    if (error instanceof yup.ValidationError) return error.message;
    throw error;
  }
}

/** A typed rate as a number, or null while it is not one a send may use. */
export function usableFeeRate(rate: string, highRate: number | null): number | null {
  if (customFeeRateError(rate, highRate) != null) return null;
  const parsed = Number(rate);
  return Number.isFinite(parsed) ? parsed : null;
}
