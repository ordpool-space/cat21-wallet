import { CAT21_POSTAGE_SATS, NBSP } from 'ordpool-sdk/core';

import type { Cat21CreateAskIntent } from '@background/cat21/types';

/**
 * Form-values shape for the Cat21 Create-Ask page. The SDK gate
 * enforces:
 *   - catId regex (`<64-hex>i<vout>`)
 *   - priceSats >= 546 (postage floor)
 *   - paymentAddress shape + network match + counterparty allowlist
 *
 * This helper catches the obvious user mistakes (empty field,
 * fractional price) so the form can surface field-level errors;
 * the SDK gate is the security boundary.
 */
export interface Cat21CreateAskFormValues {
  catId: string;
  priceSats: string;
  paymentAddress: string;
}

export const DEFAULT_CREATE_ASK_FORM_VALUES: Cat21CreateAskFormValues = {
  catId: '',
  priceSats: '21000',
  paymentAddress: '',
};

type Cat21CreateAskFormResult =
  | { ok: true; intent: Cat21CreateAskIntent }
  | { ok: false; errors: Record<keyof Cat21CreateAskFormValues, string | undefined> };

const CAT_ID_RE = /^[0-9a-f]{64}i\d+$/u;

export function validateAndCoerceCreateAskForm(
  values: Cat21CreateAskFormValues
): Cat21CreateAskFormResult {
  const errors: Cat21CreateAskFormResult & { ok: false } = {
    ok: false,
    errors: {
      catId: undefined,
      priceSats: undefined,
      paymentAddress: undefined,
    },
  };

  const catId = values.catId.trim();
  if (catId.length === 0) {
    errors.errors.catId = 'Cat ID is required';
  } else if (!CAT_ID_RE.test(catId)) {
    errors.errors.catId = 'Cat ID must look like <64-hex-txid>i<vout>';
  }

  const priceSats = Number(values.priceSats);
  if (!Number.isFinite(priceSats) || !Number.isInteger(priceSats) || priceSats <= 0) {
    errors.errors.priceSats = 'Price must be a positive integer (sat)';
  } else if (priceSats < CAT21_POSTAGE_SATS) {
    errors.errors.priceSats = `Price must be at least ${CAT21_POSTAGE_SATS}${NBSP}sat (postage floor)`;
  }

  const paymentAddress = values.paymentAddress.trim();
  if (paymentAddress.length === 0) {
    errors.errors.paymentAddress = 'Payment address is required';
  }

  if (Object.values(errors.errors).some(v => v !== undefined)) {
    return errors;
  }

  return {
    ok: true,
    // The cat to list. The confirm dialog adds everything else on its coin it
    // shows before Approve (`withShownCoinNames`).
    intent: { catId, priceSats, paymentAddress, expectedInscriptionIds: [catId] },
  };
}

/**
 * The payout of an ask is the account's own payment address: the wallet
 * accepts only bids that pay it there, so an ask that pays elsewhere could
 * never be settled from this wallet (the service refuses it as well).
 */
export function ownPayoutError(
  paymentAddress: string,
  ownPaymentAddress: string
): string | undefined {
  if (paymentAddress.trim() === ownPaymentAddress) return undefined;
  return `Use this wallet's payment address (${ownPaymentAddress}): an ask that pays elsewhere cannot be sold from this wallet.`;
}
