import { parseBidQueryParams } from 'ordpool-sdk/core';

import { parseSatAmountInput } from '@app/common/sat-amount-input';
import type { Cat21PlaceBidIntent } from '@background/cat21/types';

import { parseCatNumberField } from '../cat21-shared/cat-number-field';
import { parseFeeRateField } from '../cat21-shared/fee-rate-field';
import type { RefusedForm } from '../cat21-shared/field-errors';

/**
 * Pure helpers for the Cat21 Buy page. Two jobs:
 *
 *   1. `parseBuyTargetInput`: turn the single discovery field (a bare
 *      cat number OR a shared ask link / query string) into the
 *      target's cat number + any ask price + seller payment address
 *      the link carried.
 *   2. `validateAndCoerceBuyForm`: turn the resolved target + the bid
 *      / fee inputs into a `Cat21PlaceBidIntent`, catching obvious mistakes.
 *
 * The SDK gate (`validatePlaceBid`) is the security boundary; this helper
 * only produces field-level errors so the form is pleasant to use.
 *
 * The seller payment address ALWAYS comes from the link's `payTo` or
 * the orderbook ask, NEVER from an on-chain owner lookup (payment-
 * address-provenance HARD RULE). This helper only parses what the
 * link carried; it never derives an address.
 */

export interface Cat21BuyFormValues {
  bidSats: string;
  feeRate: string;
}

export const DEFAULT_BUY_FORM_VALUES: Cat21BuyFormValues = {
  bidSats: '',
  feeRate: '5',
};

export interface ParsedBuyTarget {
  catNumber: number | null;
  askSats: number | null;
  sellerPaymentAddress: string | null;
}

/**
 * Parse the discovery input. Accepts:
 *   - a bare cat number (`"42"`) → `{ catNumber: 42 }`, nothing else;
 *     the by-number path then looks the ask up on the orderbook.
 *   - a shared ask link or query string (the format cat21.space
 *     produces for sharing to a buyer:
 *     `"https://…?catNumber=42&askPrice=21000&payTo=bc1…"` or the bare
 *     query string) → the SDK's `parseBidQueryParams` extracts
 *     every field the seller pinned.
 */
export function parseBuyTargetInput(input: string): ParsedBuyTarget {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { catNumber: null, askSats: null, sellerPaymentAddress: null };
  }
  const bare = parseCatNumberField(trimmed);
  if (bare.ok) return { catNumber: bare.catNumber, askSats: null, sellerPaymentAddress: null };
  const parsed = parseBidQueryParams(extractQueryParams(trimmed));
  return {
    catNumber: parsed.catNumber,
    askSats: parsed.askSats,
    // `sellerPaymentAddress` is a branded PaymentAddress | null; it is
    // string-assignable and travels as-is into the intent.
    sellerPaymentAddress: parsed.sellerPaymentAddress,
  };
}

/**
 * Pull the query part out of whatever the buyer pasted: a full URL
 * (`…?a=b`), a hash-fragment link (`…#a=b`), or a bare query string
 * (`a=b&c=d`). Everything else parses to an empty param set.
 */
function extractQueryParams(input: string): URLSearchParams {
  const qIdx = input.indexOf('?');
  if (qIdx >= 0) return new URLSearchParams(input.slice(qIdx + 1));
  const hashIdx = input.indexOf('#');
  if (hashIdx >= 0) return new URLSearchParams(input.slice(hashIdx + 1));
  if (input.includes('=')) return new URLSearchParams(input);
  return new URLSearchParams();
}

type Cat21BuyFormResult =
  | { ok: true; intent: Cat21PlaceBidIntent }
  | RefusedForm<keyof Cat21BuyFormValues>;

/**
 * Coerce the resolved target + bid/fee inputs into a `Cat21PlaceBidIntent`.
 * `catId` (the cat id, its mint txid), `catNumber`, and `sellerPaymentAddress`
 * are resolved upstream (cat21-ord + the link/ask); this validates
 * only the buyer-typed bid + fee.
 */
export function validateAndCoerceBuyForm(args: {
  values: Cat21BuyFormValues;
  catId: string;
  catNumber: number;
  sellerPaymentAddress: string;
}): Cat21BuyFormResult {
  const bid = parseSatAmountInput(args.values.bidSats);
  const errors: Cat21BuyFormResult & { ok: false } = {
    ok: false,
    empty: bid.kind === 'empty' ? ['bidSats'] : [],
    errors: { bidSats: undefined, feeRate: undefined },
  };

  if (bid.kind === 'empty') errors.errors.bidSats = 'Enter your bid';
  if (bid.kind === 'invalid') errors.errors.bidSats = bid.message;
  if (bid.kind === 'amount' && bid.sats === 0) {
    errors.errors.bidSats = 'Bid must be a positive integer (sat)';
  }

  const feeRate = parseFeeRateField(args.values.feeRate);
  if (!feeRate.ok) errors.errors.feeRate = feeRate.error;

  if (bid.kind !== 'amount' || bid.sats === 0 || !feeRate.ok) return errors;

  return {
    ok: true,
    intent: {
      catId: args.catId,
      catNumber: args.catNumber,
      bidSats: bid.sats,
      sellerPaymentAddress: args.sellerPaymentAddress,
      feeRate: feeRate.feeRate,
      // The cat the buyer chose. The confirm dialog adds everything else on
      // the seller's coin it shows before Approve (`withShownCoinNames`).
      expectedCatIds: [args.catId],
      expectedInscriptionIds: [],
    },
  };
}
