import { parseSatAmountInput } from '@app/common/sat-amount-input';
import type { Cat21MintIntent } from '@background/cat21/types';

import { parseFeeRateField } from '../cat21-shared/fee-rate-field';
import { parseRecipientField } from '../cat21-shared/recipient-field';

/**
 * Form-values shape used by the Cat21 mint page. Numeric fields hold
 * the text as typed; coercion to numbers happens at submit time inside
 * `validateAndCoerceMintForm`. The tip is optional; an empty
 * `tipValueSats` means "no tip output" (consistent with how the SDK
 * mint builder skips output 1 when tip value is 0).
 */
interface Cat21MintFormValues {
  recipient: string;
  feeRate: string;
  tipAddress: string;
  tipValueSats: string;
}

/**
 * Defaults: empty recipient (the mint page fills in the account's
 * ordinals address), 5 sat/vB (above current mainnet floor, well below congestion
 * peaks), no tip.
 */
export const DEFAULT_MINT_FORM_VALUES: Cat21MintFormValues = {
  recipient: '',
  feeRate: '5',
  tipAddress: '',
  tipValueSats: '',
};

type Cat21MintFormResult =
  | { ok: true; intent: Cat21MintIntent }
  | { ok: false; errors: Record<keyof Cat21MintFormValues, string | undefined> };

/**
 * Coerce + validate the form into a `Cat21MintIntent` ready for
 * `Cat21MintConfirm`. Strict at this layer is fine: the SDK gate
 * will re-validate everything downstream, but the user wants
 * field-level errors in the form rather than a single denial reason
 * on the confirm screen.
 *
 * Rules:
 *   - recipient: non-empty after trim; address-shape validation
 *     lives in the SDK gate.
 *   - feeRate: a relayable rate, from the minimum relay fee up
 *     (`isRelayableFeeRate`, the SDK gate's own floor); fractional
 *     rates are valid, the fee in sats is rounded up when built.
 *   - tip: BOTH address and value are required if EITHER is present.
 *     Whole sats, read by `parseSatAmountInput`.
 *     Empty value AND empty address = no tip. Value 0 with a
 *     non-empty address rejects (use empty value instead).
 */
export function validateAndCoerceMintForm(values: Cat21MintFormValues): Cat21MintFormResult {
  const recipient = parseRecipientField(values.recipient);
  const errors: Cat21MintFormResult & { ok: false } = {
    ok: false,
    errors: {
      recipient: recipient.error,
      feeRate: undefined,
      tipAddress: undefined,
      tipValueSats: undefined,
    },
  };

  const feeRate = parseFeeRateField(values.feeRate);
  if (!feeRate.ok) errors.errors.feeRate = feeRate.error;

  const tipAddress = values.tipAddress.trim();
  const tipValue = parseSatAmountInput(values.tipValueSats);
  const tipPartial = tipAddress.length > 0 !== (tipValue.kind !== 'empty');
  if (tipPartial) {
    errors.errors.tipAddress = 'Tip needs both an address and a value (or leave both blank)';
    errors.errors.tipValueSats = 'Tip needs both an address and a value (or leave both blank)';
  }

  let tip: { address: string; value: number } | undefined;
  if (tipValue.kind === 'invalid') errors.errors.tipValueSats = tipValue.message;
  if (tipValue.kind === 'amount' && !tipPartial) {
    if (tipValue.sats === 0) errors.errors.tipValueSats = 'Tip must be a positive integer (sat)';
    else tip = { address: tipAddress, value: tipValue.sats };
  }

  if (!feeRate.ok || Object.values(errors.errors).some(v => v !== undefined)) {
    return errors;
  }

  return {
    ok: true,
    intent: {
      recipient: recipient.address,
      feeRate: feeRate.feeRate,
      ...(tip !== undefined ? { tip } : {}),
    },
  };
}
