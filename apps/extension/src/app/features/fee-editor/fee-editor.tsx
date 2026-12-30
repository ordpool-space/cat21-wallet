import { useState } from 'react';

import { Center, Stack, styled } from 'leather-styles/jsx';

import { Approver, Button } from '@leather.io/ui';

import { useOnMount } from '@app/common/hooks/use-on-mount';
// HACK -- Cat21: the send form's rule for a typed rate, and where its reason shows.
import {
  customFeeRateError,
  feeRatesUnknown,
} from '@app/components/bitcoin-custom-fee/custom-fee-rate';
import { FormError } from '@app/components/form-error';

import { CustomFeeItem } from './components/custom-fee-item';
import { DefaultFeesList } from './components/default-fees-list';
import { FeeItem } from './components/fee-item';
import { SelectedFeeItem } from './components/selected-fee-item';
import { useFeeEditorContext } from './fee-editor.context';

interface FeeEditorProps {
  children?: React.ReactNode;
}
function FeeEditor({ children }: FeeEditorProps) {
  const {
    customFee,
    isLoadingFees,
    fees,
    // HACK -- Cat21: a typed rate has a rule, a typed fee value has none.
    feeType,
    areFeesCurrent,
    selectedFee,
    getCustomFee,
    onGoBack,
    onSetCustomFee,
    onSetSelectedFee,
    // HACK -- Cat21: see the context.
    onStartEdit,
    onCancelEdit,
    onEndEdit,
  } = useFeeEditorContext();

  useOnMount(() => {
    /* HACK -- Cat21: Upstream:
    onSetLoadedFee(selectedFee);
    */
    onStartEdit();
  });

  function onCancel() {
    // Reset if user cancels
    /* HACK -- Cat21: Upstream:
    onSetCustomFee(selectedFee?.feeRate?.toString() || '');
    onSetSelectedFee(loadedFee);
    */
    onCancelEdit();
    onGoBack();
  }

  /* HACK -- Cat21: a typed rate is saved only inside the bounds of the send
     form and when the coins cover it, and no rate while the network's are not
     known; the reason shows until it is. */
  const [isSaveRefused, setIsSaveRefused] = useState(false);
  const refusal = feeType === 'fee-rate' ? refusedRate() : null;

  function refusedRate(): string | null {
    if (selectedFee?.priority !== 'custom') return areFeesCurrent ? null : feeRatesUnknown.options;
    const highRate = areFeesCurrent ? fees.fast.feeRate : null;
    const rateError = customFeeRateError(customFee, highRate ?? null);
    if (rateError != null) return rateError;
    const { txFee } = getCustomFee(Number(customFee));
    return txFee.amount.isGreaterThan(0) ? null : 'Insufficient funds';
  }

  function onSave() {
    // HACK -- Cat21: see `refusedRate`.
    if (refusal != null) return setIsSaveRefused(true);
    // Need to handle custom fee input change on save
    const isCustomFee = selectedFee?.priority === 'custom';
    if (isCustomFee) onSetSelectedFee(getCustomFee(Number(customFee)));
    if (!isCustomFee) {
      // HACK -- Cat21: the option as the list shows it now.
      if (feeType === 'fee-rate') onSetSelectedFee(fees[selectedFee.priority]);
      onSetCustomFee(selectedFee?.feeRate?.toString() || '');
    }
    // HACK -- Cat21: the choice is saved.
    onEndEdit();
    onGoBack();
  }

  if (isLoadingFees || !fees) return null;

  return (
    <Approver height="100%" width="100%" requester={origin}>
      <Approver.Section mt="0" py="space.05">
        <Center>
          <styled.span textStyle="heading.05">Edit fee</styled.span>
        </Center>
      </Approver.Section>
      <Approver.Section>
        <Stack gap="space.03">{children ? children : <DefaultFeesList />}</Stack>
        {/* HACK -- Cat21: why "Save" does not take the typed rate. */}
        {(isSaveRefused || !areFeesCurrent) && refusal != null ? (
          <FormError text={refusal} />
        ) : null}
      </Approver.Section>
      <Approver.Actions
        actions={[
          <Button key="cancel" onClick={onCancel} fullWidth variant="outline">
            Cancel
          </Button>,
          <Button key="save" onClick={onSave} fullWidth>
            Save
          </Button>,
        ]}
      />
    </Approver>
  );
}

FeeEditor.FeeItem = FeeItem;
FeeEditor.CustomFeeItem = CustomFeeItem;
FeeEditor.Trigger = SelectedFeeItem;

export { FeeEditor };
