import type { AccountId } from '@leather.io/models';
import type { AddressQuotedStxBalance } from '@leather.io/services';
import { StxAvatarIcon } from '@leather.io/ui';

import { useStxAccountBalance } from '@app/query/stacks/balance/stx-balance.hooks';

import { CryptoAssetItemError } from '../crypto-asset-item/crypto-asset-item-error';
import { CryptoAssetItemPlaceholder } from '../crypto-asset-item/crypto-asset-item-placeholder';

interface StxAssetItemBalanceLoaderProps {
  accountId: AccountId;
  children(
    balance: AddressQuotedStxBalance,
    isLoading: boolean,
    isLoadingAdditionalData: boolean
  ): React.ReactNode;
}
export function StxAssetItemBalanceLoader({ accountId, children }: StxAssetItemBalanceLoaderProps) {
  const stxBalance = useStxAccountBalance(accountId);
  const isLoading = stxBalance.state === 'loading';
  if (isLoading) return <CryptoAssetItemPlaceholder />;
  if (stxBalance.state === 'error') {
    return <CryptoAssetItemError caption="STX" icon={<StxAvatarIcon size="xl" />} title="Stacks" />;
  }

  return children(stxBalance.value, isLoading, false);
}
