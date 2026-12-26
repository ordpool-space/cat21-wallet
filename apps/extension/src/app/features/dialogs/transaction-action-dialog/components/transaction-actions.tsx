import { ActivitySelectors } from '@tests/selectors/activity.selectors';

import { Button } from '@leather.io/ui';

import { useWalletType } from '@app/common/use-wallet-type';

interface TransactionActionsProps {
  /* HACK -- Cat21: the id of the sentence that says what the button waits for. */
  describedBy?: string;
  isBroadcasting?: boolean;
  isDisabled?: boolean;
  isLoading?: boolean;
  onCancel(): void;
  onSubmit?(): void;
}
export function TransactionActions(props: TransactionActionsProps) {
  const { describedBy, isBroadcasting, isDisabled, isLoading, onSubmit } = props;

  const { whenWallet } = useWalletType();

  const actionText = whenWallet({ ledger: 'Confirm on Ledger', software: 'Submit' });

  return (
    <Button
      data-testid={ActivitySelectors.TransactionSubmitAction}
      type="submit"
      onClick={onSubmit}
      aria-busy={isLoading || isBroadcasting}
      borderRadius="sm"
      aria-disabled={isDisabled}
      // HACK -- Cat21: upstream has no description.
      aria-describedby={describedBy}
      disabled={isDisabled}
      flexGrow={1}
    >
      {actionText}
    </Button>
  );
}
