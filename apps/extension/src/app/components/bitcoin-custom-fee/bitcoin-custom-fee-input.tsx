import { useState } from 'react';

import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { useField } from 'formik';
import { Stack } from 'leather-styles/jsx';
import { formatSatAmount } from 'ordpool-sdk/core';

import { BitcoinError } from '@leather.io/bitcoin';
import { Input } from '@leather.io/ui';

import type { TransferRecipient } from '@shared/models/form.model';

import { useOnMount } from '@app/common/hooks/use-on-mount';
// HACK -- Cat21: the plain send's coins, for the line while they are checked.
import { notEnoughText } from '@app/features/plain-send-coins/not-enough-text';
import { plainSendCopy } from '@app/features/plain-send-coins/plain-send-coins-notice';
import { plainSendCta } from '@app/features/plain-send-coins/plain-send-coins.model';
import { heldForShortfall } from '@app/features/plain-send-coins/plain-send-fees';
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';

import { ErrorLabel } from '../error-label';
import { BitcoinCustomFeeFiat } from './bitcoin-custom-fee-fiat';
import { useBitcoinCustomFee } from './hooks/use-bitcoin-custom-fee';

const feeInputLabel = 'sats/vB';

interface Props {
  onClick?(): void;
  isSendingMax: boolean;
  recipients: TransferRecipient[];
  hasInsufficientBalanceError: boolean;
  errorMessage?: string;
  setCustomFeeInitialValue?(value: string): void;
  customFeeInitialValue: string;
  // HACK -- Cat21: why the form does not take the typed rate; without it the field says nothing.
  rateError?: string | null;
}

export function BitcoinCustomFeeInput({
  onClick,
  isSendingMax,
  recipients,
  hasInsufficientBalanceError,
  setCustomFeeInitialValue,
  customFeeInitialValue,
  rateError = null,
}: Props) {
  const [field] = useField('feeRate');

  const [feeValue, setFeeValue] = useState<null | {
    fee: number;
    fiatFeeValue: string;
  }>(null);

  const getCustomFeeValues = useBitcoinCustomFee({
    isSendingMax,
    recipients,
  });
  /* HACK -- Cat21: the plain send's coins: while they are checked or could not
     be read the fee is not known, and the field says why in place of a number. */
  const sendCoins = usePlainSendCoins();
  const coinsLine =
    sendCoins.status === 'coins-unknown'
      ? plainSendCopy.coinsUnknown
      : plainSendCta(sendCoins).label;
  const [unknownError, setUnknownError] = useState(false);
  const [customInsufficientBalanceError, setCustomInsufficientBalanceError] = useState(false);

  const hasError = hasInsufficientBalanceError || unknownError || customInsufficientBalanceError;
  const errorMessage =
    hasInsufficientBalanceError || customInsufficientBalanceError
      ? notEnoughText(
          heldForShortfall(sendCoins, Number(field.value), { recipients, isSendingMax }),
          'Insufficient funds'
        )
      : 'Unknown error';

  function processFeeValue(feeRate: string) {
    try {
      const feeValues = getCustomFeeValues(Number(feeRate));
      setFeeValue(feeValues);

      setUnknownError(false);
      /* HACK -- Cat21: settled coins with none to pay from is a shortfall, not a
         blank. Upstream:
      setCustomInsufficientBalanceError(false);
      */
      setCustomInsufficientBalanceError(feeValues == null && sendCoins.status === 'ready');
    } catch (err) {
      if (err instanceof BitcoinError && err.message === 'InsufficientFunds') {
        return setCustomInsufficientBalanceError(true);
      }

      setUnknownError(true);
    }
  }

  function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const value = e.target.value;
    setCustomFeeInitialValue?.(e.target.value);
    processFeeValue(value);
  }

  useOnMount(() => {
    processFeeValue(customFeeInitialValue);
  });

  /* HACK -- Cat21: when the coins' state changes (they settle), the fee is
     priced again, so the field does not stay blank until the next keystroke.
     State adjusted during render, React's pattern for a changed input. */
  const [pricedAt, setPricedAt] = useState(sendCoins.status);
  if (pricedAt !== sendCoins.status) {
    setPricedAt(sendCoins.status);
    processFeeValue(String(field.value));
  }
  return (
    <Stack gap="space.05">
      <Stack>
        {/* HACK -- Cat21: Upstream:
        <Input.Root hasError={hasError}>
        */}
        <Input.Root hasError={hasError || rateError != null}>
          <Input.Label>{feeInputLabel}</Input.Label>
          <Input.Field
            data-testid={ActivitySelectors.TransactionActionFeeInput}
            onClick={onClick}
            {...field}
            onChange={e => {
              field.onChange(e);
              onChange?.(e);
            }}
          />
        </Input.Root>
        {/* HACK -- Cat21: why the typed rate is not taken comes first. Upstream:
        {hasError && <ErrorLabel>{errorMessage}</ErrorLabel>}
        */}
        {rateError != null || hasError ? (
          <ErrorLabel>{rateError ?? errorMessage}</ErrorLabel>
        ) : null}
      </Stack>

      {!hasError && feeValue && (
        <BitcoinCustomFeeFiat
          // HACK -- Cat21: upstream: feeInBtc={satToBtc(feeValue.fee).toString()}
          feeAmount={formatSatAmount(feeValue.fee)}
          fiatFeeValue={feeValue.fiatFeeValue}
        />
      )}
      {/* HACK -- Cat21: no number while the fee is not known; the coins' state instead. */}
      {!hasError && feeValue == null && coinsLine ? (
        <span data-testid="bitcoin-custom-fee-checking">{coinsLine}</span>
      ) : null}
    </Stack>
  );
}
