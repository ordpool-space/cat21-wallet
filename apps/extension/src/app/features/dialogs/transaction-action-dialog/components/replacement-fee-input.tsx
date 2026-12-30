import { useLayoutEffect, useRef } from 'react';

import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { useFormikContext } from 'formik';
import { Stack } from 'leather-styles/jsx';
import { formatSatAmount } from 'ordpool-sdk/core';

import { Caption, Input } from '@leather.io/ui';

import { ErrorLabel } from '@app/components/error-label';
import { useAmountText } from '@app/features/psbt-signer/hooks/use-amount-text';

import type { HeldBack, ReplacementQuote } from '../hooks/cat21-rbf-fee';

const heldBackMessages: Record<HeldBack, string> = {
  'fee-changed': 'The fee changed while your coins were checked. Check it and try again.',
  'evicts-more':
    'Another transaction spends this one now, and raising the fee would replace it too. Check the list and try again.',
};

interface ReplacementFeeProps {
  /** The fee the replacement pays at a typed rate: the answer the signature uses. */
  quoteFee(feeRate: string): ReplacementQuote;
}

/** The answer for the typed rate; an empty field is no mistake until it is submitted. */
function useTypedQuote(quoteFee: ReplacementFeeProps['quoteFee']) {
  const { values, submitCount } = useFormikContext<{ feeRate: string }>();
  const { feeSats, error } = quoteFee(values.feeRate);
  return { feeSats, error: values.feeRate.trim() === '' && submitCount === 0 ? null : error };
}

interface ReplacementFeeInputProps extends ReplacementFeeProps {
  /** From Submit until the answer, so that the shown fee is the one being signed. */
  isDisabled: boolean;
}

/** The fee rate of a replacement. */
export function ReplacementFeeInput({ quoteFee, isDisabled }: ReplacementFeeInputProps) {
  const { values, handleChange } = useFormikContext<{ feeRate: string }>();
  const { error } = useTypedQuote(quoteFee);
  const field = useRef<HTMLInputElement>(null);

  // A longer answer below leaves less room for the part the field scrolls in.
  useLayoutEffect(() => {
    if (field.current !== null && field.current === document.activeElement) {
      field.current.scrollIntoView({ block: 'nearest' });
    }
  }, [error]);

  return (
    <Input.Root hasError={error !== null}>
      <Input.Label>sats/vB</Input.Label>
      <Input.Field
        ref={field}
        style={{ scrollMarginBlock: '8px' }}
        data-testid={ActivitySelectors.TransactionActionFeeInput}
        name="feeRate"
        value={values.feeRate}
        onChange={handleChange}
        disabled={isDisabled}
      />
    </Input.Root>
  );
}

interface ReplacementFeeResultProps extends ReplacementFeeProps {
  /** The fee the pending transaction pays now. */
  originalFeeSats: number;
  /** Why the last Submit signed nothing, when the dialog shows something new to look at. */
  heldBack: HeldBack | null;
}

/** What Submit does: the fee the replacement pays, or why it signs nothing. */
export function ReplacementFeeResult({
  originalFeeSats,
  quoteFee,
  heldBack,
}: ReplacementFeeResultProps) {
  const { feeSats, error } = useTypedQuote(quoteFee);
  const amountText = useAmountText();

  return (
    <Stack gap="space.02">
      {heldBack ? (
        <ErrorLabel role="alert" data-testid="increase-fee-changed">
          {heldBackMessages[heldBack]}
        </ErrorLabel>
      ) : null}
      {error !== null ? <ErrorLabel data-testid="increase-fee-error">{error}</ErrorLabel> : null}
      {feeSats !== null ? (
        <Caption data-testid="increase-fee-new-fee">
          New fee: {amountText(BigInt(feeSats))} (before: {formatSatAmount(originalFeeSats)})
        </Caption>
      ) : null}
    </Stack>
  );
}
