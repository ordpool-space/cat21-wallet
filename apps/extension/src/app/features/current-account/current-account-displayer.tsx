import { useSelector } from 'react-redux';

/* HACK -- Cat21: see `balanceLabel`. Upstream:
import { Box } from 'leather-styles/jsx';
*/

import { useAccountDisplayName } from '@app/common/hooks/account/use-account-names';
/* HACK -- Cat21: see `balanceLabel`. Upstream:
import { AccountTotalBalance } from '@app/components/account-total-balance';
*/
import { AccountAddresses } from '@app/components/account/account-addresses';
import { AccountListItemLayout } from '@app/components/account/account-list-item.layout';
import { AccountNameLayout } from '@app/components/account/account-name';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useStacksAccount } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';
import { selectCurrentAccount } from '@app/store/software-keys/software-key.selectors';
import { AccountAvatarItem } from '@app/ui/components/account/account-avatar/account-avatar-item';

interface CurrentAccountDisplayerProps {
  onSelectAccount(): void;
}
export function CurrentAccountDisplayer({ onSelectAccount }: CurrentAccountDisplayerProps) {
  const current = useCurrentAccountId();

  const currentAccount = useSelector(selectCurrentAccount);
  const stacksAccount = useStacksAccount(currentAccount);
  const { data: name = '' } = useAccountDisplayName({
    address: stacksAccount?.address || '',
    index: current.accountIndex,
  });
  return (
    <AccountListItemLayout
      withChevron
      fingerprint={currentAccount.fingerprint}
      accountIndex={current.accountIndex}
      accountAddresses={<AccountAddresses accountId={current} />}
      accountName={<AccountNameLayout isLoading={false}>{name}</AccountNameLayout>}
      avatar={
        <AccountAvatarItem
          index={current.accountIndex}
          publicKey={stacksAccount?.stxPublicKey || ''}
        />
      }
      /* HACK -- Cat21: a site asks here to be connected, and no server hears of an address
         before a person agrees. Upstream:
      balanceLabel={
        // Hack to center element without adjusting AccountListItemLayout
        <Box pos="relative" top={12}>
          <AccountTotalBalance accountId={current} />
        </Box>
      }
      */
      balanceLabel={null}
      isLoading={false}
      isSelected={false}
      onSelectAccount={() => onSelectAccount()}
    />
  );
}
