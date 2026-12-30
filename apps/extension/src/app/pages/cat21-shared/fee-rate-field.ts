import { BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE, NBSP, isRelayableFeeRate } from 'ordpool-sdk/core';

import { parseDecimalInput } from '@app/common/decimal-input';

/**
 * The fee rate a form field holds: a relayable rate, from the minimum relay fee
 * up (`isRelayableFeeRate`, the SDK gate's own floor). Fractional rates are
 * valid; the fee in sats is rounded up when the transaction is built.
 */
export function parseFeeRateField(
  raw: string,
  label = 'Fee rate'
): { ok: true; feeRate: number } | { ok: false; error: string } {
  // Formik hands over a number for a `type="number"` field.
  const feeRate = Number(parseDecimalInput(String(raw)) ?? NaN);
  if (isRelayableFeeRate(feeRate)) return { ok: true, feeRate };
  return {
    ok: false,
    error: `${label} must be at least ${BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE}${NBSP}sat/vB`,
  };
}
