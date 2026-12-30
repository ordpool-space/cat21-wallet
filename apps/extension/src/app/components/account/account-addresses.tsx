import { HStack } from 'leather-styles/jsx';

import type { AccountId } from '@leather.io/models';
/* HACK -- Cat21: one address, so no `BulletSeparator` between two. Upstream:
import { BulletSeparator, Caption } from '@leather.io/ui';
*/
import { Caption } from '@leather.io/ui';
import { truncateMiddle } from '@leather.io/utils';

import { useBitcoinNativeSegwitAccountLoader } from '../loaders/bitcoin-account-loader';

/* HACK -- Cat21: Stacks off in cat21-wallet. Upstream:
import { useStacksAccountLoader } from '../loaders/stacks-account-loader';
*/

interface AccountAddressesProps {
  accountId: AccountId;
}
export function AccountAddresses({ accountId }: AccountAddressesProps) {
  /* HACK -- Cat21: Stacks off in cat21-wallet, so an account shows its Bitcoin
     address only. Upstream:
  const account = useStacksAccountLoader({ accountId });
  */
  const signer = useBitcoinNativeSegwitAccountLoader({ accountId });
  return (
    <HStack alignItems="center" gap="space.02" whiteSpace="nowrap">
      {/* HACK -- Cat21: Upstream:
      <BulletSeparator>
        {account ? <Caption>{truncateMiddle(account.address, 4)}</Caption> : null}
        {signer ? <Caption>{truncateMiddle(signer.address, 4)}</Caption> : null}
      </BulletSeparator>
      */}
      {signer ? <Caption>{truncateMiddle(signer.address, 4)}</Caption> : null}
    </HStack>
  );
}
