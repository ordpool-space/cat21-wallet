import { CAT21_POSTAGE_SATS, type CatId, NBSP } from 'ordpool-sdk/core';

import { parseSatAmountInput } from '@app/common/sat-amount-input';
import type { Cat21CreateAskIntent } from '@background/cat21/types';

import { parseCatNumberField } from '../cat21-shared/cat-number-field';
import type { RefusedForm } from '../cat21-shared/field-errors';

/**
 * Form-values shape for the List-for-sale page. The cat is named by its
 * number; the page looks up the cat id the intent carries. The SDK gate
 * enforces the cat id, priceSats >= 546 and the payment address (shape,
 * network, counterparty allowlist).
 *
 * This helper catches the obvious user mistakes (empty field,
 * fractional price) so the form can surface field-level errors;
 * the SDK gate is the security boundary.
 */
export interface Cat21CreateAskFormValues {
  catNumber: string;
  priceSats: string;
  paymentAddress: string;
}

/** No price is suggested: the seller names it. */
export const DEFAULT_CREATE_ASK_FORM_VALUES: Cat21CreateAskFormValues = {
  catNumber: '',
  priceSats: '',
  paymentAddress: '',
};

type Cat21CreateAskFormResult =
  | { ok: true; catNumber: number; priceSats: number; paymentAddress: string }
  | RefusedForm<keyof Cat21CreateAskFormValues>;

export function validateAndCoerceCreateAskForm(
  values: Cat21CreateAskFormValues
): Cat21CreateAskFormResult {
  const price = parseSatAmountInput(values.priceSats);
  const errors: Cat21CreateAskFormResult & { ok: false } = {
    ok: false,
    empty: price.kind === 'empty' ? ['priceSats'] : [],
    errors: {
      catNumber: undefined,
      priceSats: undefined,
      paymentAddress: undefined,
    },
  };

  const cat = parseCatNumberField(values.catNumber);
  if (!cat.ok) errors.errors.catNumber = cat.error;

  if (price.kind === 'empty') errors.errors.priceSats = 'Enter a price';
  if (price.kind === 'invalid') errors.errors.priceSats = price.message;
  if (price.kind === 'amount' && price.sats < CAT21_POSTAGE_SATS) {
    errors.errors.priceSats = `Price must be at least ${CAT21_POSTAGE_SATS}${NBSP}sat`;
  }

  const paymentAddress = values.paymentAddress.trim();
  if (paymentAddress.length === 0) {
    errors.errors.paymentAddress = 'Payment address is required';
  }

  if (
    !cat.ok ||
    price.kind !== 'amount' ||
    Object.values(errors.errors).some(v => v !== undefined)
  ) {
    return errors;
  }

  return { ok: true, catNumber: cat.catNumber, priceSats: price.sats, paymentAddress };
}

/**
 * The ask intent for the looked-up cat. It names the cat to list; the confirm
 * dialog adds everything else on its coin it shows before Approve
 * (`withShownCoinNames`).
 */
export function createAskIntentFor(
  form: { priceSats: number; paymentAddress: string },
  catId: CatId
): Cat21CreateAskIntent {
  return {
    catId,
    priceSats: form.priceSats,
    paymentAddress: form.paymentAddress,
    expectedCatIds: [catId],
    expectedInscriptionIds: [],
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
