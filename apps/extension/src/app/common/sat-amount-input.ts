import { NBSP } from 'ordpool-sdk/core';

/** Every sat there can ever be, 21 000 000 BTC: no field takes a larger amount. */
const MAX_SATS = 2_100_000_000_000_000;

/** The message under a sats field whose text is not an amount. Every form shows these words; none writes its own. */
export const SAT_AMOUNT_INPUT_ERROR = `Enter whole sats without a comma or a point, for example 21${NBSP}000.`;

/** What a person typed into a sats field. An empty field is neither an amount nor a mistake. */
export type SatAmountInput =
  | { kind: 'empty' }
  | { kind: 'amount'; sats: number }
  | { kind: 'invalid'; message: string };

/**
 * Reads the text of a sats field: digits, with ordinary and no-break spaces
 * anywhere, so an amount copied from a page ("21 000") goes back in. A comma or
 * a point is refused, not read: "21,000" is twenty-one thousand to one reader
 * and twenty-one to the next.
 *
 * It knows no minimum: what is too little depends on the action. The name and
 * the answer are those of ordpool-sdk's function for the same field.
 */
export function parseSatAmountInput(raw: string): SatAmountInput {
  const digits = raw.replaceAll(' ', '').replaceAll(NBSP, '');
  if (digits === '') return { kind: 'empty' };
  const sats = /^[0-9]+$/u.test(digits) ? Number(digits) : NaN;
  return sats <= MAX_SATS
    ? { kind: 'amount', sats }
    : { kind: 'invalid', message: SAT_AMOUNT_INPUT_ERROR };
}
