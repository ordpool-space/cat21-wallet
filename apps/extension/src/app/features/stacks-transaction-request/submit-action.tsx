import { TransactionRequestSelectors } from '@tests/selectors/requests.selectors';
import { useFormikContext } from 'formik';

import { StacksTransactionFormValues } from '@shared/models/form.model';

import { ApproveButton } from '@app/features/shown-fee/approve-button';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';
import { useTransactionError } from '@app/features/stacks-transaction-request/hooks/use-transaction-error';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { useStacksHighFeeWarningContext } from '../stacks-high-fee-warning/stacks-high-fee-warning-container';

interface Props {
  canSubmit: boolean;
}

export function StacksTxSubmitAction({ canSubmit }: Props) {
  const { handleSubmit, values, validateForm, isSubmitting } =
    useFormikContext<StacksTransactionFormValues>();

  const account = useCurrentAccountId();
  const network = useCurrentNetwork();
  const context = useStacksHighFeeWarningContext();

  const error = useTransactionError();

  const isDisabled = !!error || Number(values.fee) < 0 || !canSubmit;

  async function onConfirmTransaction() {
    const formErrors = await validateForm();

    if (context.isHighFeeWithNoFormErrors(formErrors, values.fee))
      return context.setShowHighFeeWarningSheet(true);

    handleSubmit();
  }

  return (
    // HACK -- Cat21: takes a deliberate press only. Upstream: a Button with
    // onClick={onConfirmTransaction}
    <ApproveButton
      aria-busy={isSubmitting}
      data-testid={TransactionRequestSelectors.BtnConfirmTransaction}
      disabled={isDisabled}
      fullWidth
      mt="space.04"
      shown={textOfShown([values, account, network.id])}
      onApprove={onConfirmTransaction}
      type="submit"
    >
      Confirm
    </ApproveButton>
  );
}
