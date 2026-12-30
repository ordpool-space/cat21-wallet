import { useFormikContext } from 'formik';
import { HStack, Stack } from 'leather-styles/jsx';

import { AddressDisplayer, Caption } from '@leather.io/ui';

import { useAmountText } from '@app/features/psbt-signer/hooks/use-amount-text';

import type { ReplacementQuote } from '../hooks/cat21-rbf-fee';
import type { OriginalOutput } from '../hooks/original-transaction';

interface ReplacementOutputsProps {
  /** Every output of the original in its order; the last one is the wallet's own change. */
  outputs: OriginalOutput[];
  isMint: boolean;
  originalFeeSats: number;
  /** The fee the replacement pays at a typed rate: the answer the signature uses. */
  quoteFee(feeRate: string): ReplacementQuote;
}

/**
 * Who gets what in the replacement: every recipient with the whole address and the amount,
 * and what comes back once the fee at the typed rate is paid. Without such a fee there is
 * no amount to name for the change.
 */
export function ReplacementOutputs({
  outputs,
  isMint,
  originalFeeSats,
  quoteFee,
}: ReplacementOutputsProps) {
  const { values } = useFormikContext<{ feeRate: string }>();
  const { feeSats } = quoteFee(values.feeRate);
  const amountText = useAmountText();

  function satsOf(position: number, valueSats: number): number | null {
    if (position < outputs.length - 1) return valueSats;
    return feeSats === null ? null : valueSats + originalFeeSats - feeSats;
  }

  return (
    <Stack gap="space.04">
      {outputs.map(({ address, valueSats }, position) => {
        const sats = satsOf(position, valueSats);
        return (
          <Stack key={position} gap="space.01" data-testid="increase-fee-output">
            <HStack justifyContent="space-between">
              <Caption>{position < outputs.length - 1 ? 'To' : 'Back to you'}</Caption>
              {sats !== null && (
                <Caption color="ink.text-primary">{amountText(BigInt(sats))}</Caption>
              )}
            </HStack>
            {address !== null && <AddressDisplayer address={address} />}
            {isMint && position === 0 && <Caption>Mints a cat</Caption>}
          </Stack>
        );
      })}
    </Stack>
  );
}
