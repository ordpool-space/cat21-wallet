import {
  BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE,
  type CatId,
  NBSP,
  isRelayableFeeRate,
} from 'ordpool-sdk/core';

import type { Cat21TransferIntent } from '@background/cat21/types';

import { parseCatNumberField } from '../cat21-shared/cat-number-field';

/**
 * Form-values shape for the Send page. The cat is named by its number,
 * pre-filled by the cat list's Send button via location.state; the page
 * looks up the cat id for the intent (`lookupCatIdByNumber`).
 */
export interface Cat21TransferFormValues {
  catNumber: string;
  recipient: string;
  feeRate: string;
}

export const DEFAULT_TRANSFER_FORM_VALUES: Cat21TransferFormValues = {
  catNumber: '',
  recipient: '',
  feeRate: '5',
};

type Cat21TransferFormResult =
  | { ok: true; catNumber: number; recipient: string; feeRate: number }
  | { ok: false; errors: Record<keyof Cat21TransferFormValues, string | undefined> };

/**
 * Coerce + validate the Send form. Form-level only: the SDK gate
 * re-validates everything (cat id, address shape, network match, fee-rate
 * caps) at the confirm step.
 */
export function validateAndCoerceTransferForm(
  values: Cat21TransferFormValues
): Cat21TransferFormResult {
  const errors: Cat21TransferFormResult & { ok: false } = {
    ok: false,
    errors: {
      catNumber: undefined,
      recipient: undefined,
      feeRate: undefined,
    },
  };

  const cat = parseCatNumberField(values.catNumber);
  if (!cat.ok) errors.errors.catNumber = cat.error;

  const recipient = values.recipient.trim();
  if (recipient.length === 0) {
    errors.errors.recipient = 'Recipient address is required';
  }

  const feeRate = Number(values.feeRate);
  if (!isRelayableFeeRate(feeRate)) {
    errors.errors.feeRate = `Fee rate must be at least ${BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE}${NBSP}sat/vB`;
  }

  if (!cat.ok || Object.values(errors.errors).some(v => v !== undefined)) {
    return errors;
  }

  return { ok: true, catNumber: cat.catNumber, recipient, feeRate };
}

/** The send intent for the looked-up cat. */
export function transferIntentFor(
  form: { recipient: string; feeRate: number },
  catId: CatId
): Cat21TransferIntent {
  return { catId, recipient: form.recipient, feeRate: form.feeRate };
}
