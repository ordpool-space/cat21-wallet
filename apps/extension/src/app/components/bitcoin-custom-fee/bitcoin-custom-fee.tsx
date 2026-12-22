import { Dispatch, SetStateAction, useCallback, useRef } from 'react';

import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Form, Formik } from 'formik';
import { Stack, styled } from 'leather-styles/jsx';
import * as yup from 'yup';

import type { BtcFeeType } from '@leather.io/models';
import { Button, Link } from '@leather.io/ui';

import type { TransferRecipient } from '@shared/models/form.model';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';

import { OnChooseFeeArgs } from '../bitcoin-fees-list/bitcoin-fees-list';
import { BitcoinCustomFeeInput } from './bitcoin-custom-fee-input';
// HACK -- Cat21: the rule for a typed rate.
import { customFeeRateError, customFeeRateSchema } from './custom-fee-rate';
import { useBitcoinCustomFee } from './hooks/use-bitcoin-custom-fee';

interface BitcoinCustomFeeProps {
  amount: number;
  customFeeInitialValue: string;
  hasInsufficientBalanceError: boolean;
  isSendingMax: boolean;
  onChooseFee(args: OnChooseFeeArgs): Promise<void>;
  onSetSelectedFeeType(value: BtcFeeType | null): void;
  onValidateBitcoinSpend(value: number): boolean;
  recipients: TransferRecipient[];
  setCustomFeeInitialValue: Dispatch<SetStateAction<string>>;
  /* HACK -- Cat21: the network's high rate, null while it is not known. Upstream:
  maxCustomFeeRate: number;
  */
  highFeeRate: number | null;
}

export function BitcoinCustomFee({
  customFeeInitialValue,
  hasInsufficientBalanceError,
  isSendingMax,
  onChooseFee,
  onSetSelectedFeeType,
  onValidateBitcoinSpend,
  recipients,
  setCustomFeeInitialValue,
  highFeeRate,
}: BitcoinCustomFeeProps) {
  const feeInputRef = useRef<HTMLInputElement | null>(null);
  const getCustomFeeValues = useBitcoinCustomFee({
    isSendingMax,
    recipients,
  });

  const onChooseCustomBtcFee = useCallback(
    async ({ feeRate }: { feeRate: string }) => {
      onSetSelectedFeeType(null);
      /* HACK -- Cat21: no fee is chosen while it is not known. Upstream:
      const { fee: feeValue } = getCustomFeeValues(Number(feeRate));
      */
      const feeValues = getCustomFeeValues(Number(feeRate));
      if (feeValues == null) return;
      const feeValue = feeValues.fee;
      const isValid = onValidateBitcoinSpend(feeValue);
      if (!isValid) return;
      /* HACK -- Cat21: with the typed rate as the choice. Upstream:
      await onChooseFee({ feeRate: Number(feeRate), feeValue, time: '', isCustomFee: true });
      */
      const typed = Number(feeRate);
      await onChooseFee({ feeRate: typed, feeValue, time: '', choice: { typed } });
    },
    [onSetSelectedFeeType, getCustomFeeValues, onValidateBitcoinSpend, onChooseFee]
  );

  /* HACK -- Cat21: the rule for a typed rate, shared with `sendTransfer`
     (`customFeeRateSchema`). Upstream:
  const validationSchema = yup.object({
    feeRate: yup
      .number()
      .required('Fee is required')
      .integer('Fee must be a whole number')
      .test({
        message: 'Fee is too high',
        test: value => {
          return value <= maxCustomFeeRate;
        },
      }),
  });
  */
  const validationSchema = yup.object({ feeRate: customFeeRateSchema(highFeeRate) });

  return (
    <Formik
      initialValues={{ feeRate: customFeeInitialValue.toString() }}
      onSubmit={onChooseCustomBtcFee}
      validateOnChange={false}
      validateOnBlur={false}
      validateOnMount={false}
      validationSchema={validationSchema}
    >
      {props => (
        <Form>
          <Stack gap="space.06" mt="space.02">
            <Stack gap="space.05">
              <styled.span color="ink.text-subdued" textStyle="body.02" maxWidth="21.5rem">
                Higher fee rates typically lead to faster confirmation times.
                <Link
                  ml="space.01"
                  onClick={() => openInNewTab('https://buybitcoinworldwide.com/fee-calculator/')}
                  textStyle="body.02"
                >
                  View fee calculator
                </Link>
              </styled.span>
              <BitcoinCustomFeeInput
                isSendingMax={isSendingMax}
                onClick={async () => {
                  feeInputRef.current?.focus();
                  await props.setValues({ ...props.values });
                }}
                customFeeInitialValue={customFeeInitialValue}
                /* HACK -- Cat21: the reason belongs to the rate it was given for. Upstream:
                setCustomFeeInitialValue={setCustomFeeInitialValue}
                */
                setCustomFeeInitialValue={value => {
                  props.setFieldError('feeRate', undefined);
                  setCustomFeeInitialValue(value);
                }}
                recipients={recipients}
                hasInsufficientBalanceError={hasInsufficientBalanceError}
                /* HACK -- Cat21: why the typed rate is not taken: from the refused
                   click until it is changed, and always while the network's rates
                   are not known. It is read anew when those arrive. */
                rateError={
                  props.errors.feeRate != null || highFeeRate == null
                    ? customFeeRateError(props.values.feeRate, highFeeRate)
                    : null
                }
              />
            </Stack>
            <Button
              data-testid={SendCryptoAssetSelectors.PreviewSendTxBtn}
              disabled={!props.values.feeRate}
              type="submit"
            >
              Use custom fee
            </Button>
          </Stack>
        </Form>
      )}
    </Formik>
  );
}
