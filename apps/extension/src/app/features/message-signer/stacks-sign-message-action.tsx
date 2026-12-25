import { Grid } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { useWalletType } from '@app/common/use-wallet-type';
import { ApproveButton } from '@app/features/shown-fee/approve-button';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

interface StacksSignMessageActionsProps {
  onSignMessage(): void;
  onSignMessageCancel(): void;
  isLoading: boolean;
  /* HACK -- Cat21: what is signed, and for whom (`textOfShown`). */
  shown: string;
}
export function SignMessageActions(props: StacksSignMessageActionsProps) {
  const { onSignMessage, onSignMessageCancel, isLoading, shown } = props;
  const { whenWallet } = useWalletType();
  const account = useCurrentAccountId();
  const network = useCurrentNetwork();

  return (
    // HACK -- Cat21: the two buttons share the width that is there. Upstream: an HStack, each
    // button with width="50%".
    <Grid columns={2} gap="space.04">
      <Button onClick={onSignMessageCancel} variant="outline" width="100%">
        Cancel
      </Button>
      {/* HACK -- Cat21: takes a deliberate press only. Upstream:
      <Button aria-busy={isLoading} onClick={onSignMessage} width="100%"> */}
      <ApproveButton
        aria-busy={isLoading}
        shown={textOfShown([shown, account, network.id])}
        onApprove={onSignMessage}
        width="100%"
      >
        {whenWallet({ software: 'Sign', ledger: 'Sign on Ledger' })}
      </ApproveButton>
    </Grid>
  );
}
