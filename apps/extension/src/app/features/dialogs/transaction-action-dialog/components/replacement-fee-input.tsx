import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { useFormikContext } from 'formik';
import { Stack } from 'leather-styles/jsx';
import { NBSP, formatSats } from 'ordpool-sdk/core';

import { Caption, Input } from '@leather.io/ui';

import { ErrorLabel } from '@app/components/error-label';

import type { HeldBack, ReplacementQuote } from '../hooks/cat21-rbf-fee';

const heldBackMessages: Record<HeldBack, string> = {
  'fee-changed': 'The fee changed while your coins were checked. Check it and try again.',
  'evicts-more':
    'Another transaction spends this one now, and raising the fee would replace it too. Check the list and try again.',
};

function inSats(sats: number): string {
  return `${formatSats(sats)}${NBSP}sats`;
}

interface ReplacementFeeInputProps {
  /** The fee the pending transaction pays now. */
  originalFeeSats: number;
  /** The fee the replacement pays at a typed rate: the answer the signature uses. */
  quoteFee(feeRate: string): ReplacementQuote;
  /** Why the last Submit signed nothing, when the dialog shows something new to look at. */
  heldBack: HeldBack | null;
  /** From Submit until the answer, so that the shown fee is the one being signed. */
  isDisabled: boolean;
}

/** The fee rate of a replacement, and the fee in sats it pays at that rate. */
export function ReplacementFeeInput({
  originalFeeSats,
  quoteFee,
  heldBack,
  isDisabled,
}: ReplacementFeeInputProps) {
  const { values, handleChange, submitCount } = useFormikContext<{ feeRate: string }>();
  const { feeSats, error } = quoteFee(values.feeRate);
  // An empty field is no mistake until it is submitted.
  const shownError = values.feeRate.trim() === '' && submitCount === 0 ? null : error;

  return (
    <Stack gap="space.03">
      <Input.Root hasError={shownError !== null}>
        <Input.Label>sats/vB</Input.Label>
        <Input.Field
          data-testid={ActivitySelectors.TransactionActionFeeInput}
          name="feeRate"
          value={values.feeRate}
          onChange={handleChange}
          disabled={isDisabled}
        />
      </Input.Root>
      {shownError !== null ? (
        <ErrorLabel data-testid="increase-fee-error">{shownError}</ErrorLabel>
      ) : null}
      {feeSats !== null ? (
        <Caption data-testid="increase-fee-new-fee">
          New fee: {inSats(feeSats)} (before: {inSats(originalFeeSats)})
        </Caption>
      ) : null}
      {heldBack ? (
        <ErrorLabel role="alert" data-testid="increase-fee-changed">
          {heldBackMessages[heldBack]}
        </ErrorLabel>
      ) : null}
    </Stack>
  );
}
