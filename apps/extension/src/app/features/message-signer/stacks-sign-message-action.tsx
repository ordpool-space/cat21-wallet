import { Grid } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { useWalletType } from '@app/common/use-wallet-type';

interface StacksSignMessageActionsProps {
  onSignMessage(): void;
  onSignMessageCancel(): void;
  isLoading: boolean;
}
export function SignMessageActions(props: StacksSignMessageActionsProps) {
  const { onSignMessage, onSignMessageCancel, isLoading } = props;
  const { whenWallet } = useWalletType();

  return (
    // HACK -- Cat21: the two buttons share the width that is there. Upstream: an HStack, each
    // button with width="50%".
    <Grid columns={2} gap="space.04">
      <Button onClick={onSignMessageCancel} variant="outline" width="100%">
        Cancel
      </Button>
      <Button aria-busy={isLoading} onClick={onSignMessage} width="100%">
        {whenWallet({ software: 'Sign', ledger: 'Sign on Ledger' })}
      </Button>
    </Grid>
  );
}
