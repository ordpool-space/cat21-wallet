import { memo } from 'react';

import type { AccountId } from '@leather.io/models';

import { AccountTotalBalanceLayout } from '@app/components/account-total-balance.layout';
import { useAccountTotalBalance } from '@app/query/common/account-balance/account-balance.query';
import { useCurrentAccountId } from '@app/store/accounts/account';

interface AccountTotalBalanceProps {
  accountId: AccountId;
}
export const AccountTotalBalance = memo(function AccountTotalBalance({
  accountId,
}: AccountTotalBalanceProps) {
  const accountTotalBalance = useAccountTotalBalance(accountId);
  const currentAccountId = useCurrentAccountId();
  const isCurrent =
    currentAccountId?.fingerprint === accountId.fingerprint &&
    currentAccountId.accountIndex === accountId.accountIndex;

  /* HACK -- Cat21: every state is said, never left empty: the account
     switcher and the recipient list render this for accounts that are not
     read yet or could not be read, and a blank or a 0 there reads as an
     empty account. Upstream:
  if (accountTotalBalance.state !== 'loading' && !accountTotalBalance.value) return null;

  return (
    <SkeletonLoader height="20px" isLoading={accountTotalBalance.state === 'loading'}>
      <styled.span
        className={shimmerStyles}
        textStyle="label.02"
        data-state={accountTotalBalance.state === 'loading' ? 'loading' : undefined}
      >
        {accountTotalBalance.value && (
          <PrivateText>{formatCurrency(accountTotalBalance.value)}</PrivateText>
        )}
      </styled.span>
    </SkeletonLoader>
  );
  */
  return (
    <AccountTotalBalanceLayout
      balance={
        accountTotalBalance.state === 'success'
          ? { state: 'known', value: accountTotalBalance.value }
          : { state: accountTotalBalance.state }
      }
      isCurrent={isCurrent}
    />
  );
});
