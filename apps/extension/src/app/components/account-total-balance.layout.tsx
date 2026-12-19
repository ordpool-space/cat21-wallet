import { styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';
import { shimmerStyles } from '@leather.io/ui';

import { formatCurrency } from '@app/common/currency-formatter';
import { PrivateText } from '@app/components/privacy/private-text';

/* HACK -- Cat21: an account's total in the states it can be in. */
export type AccountTotalBalanceState =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'known'; value: Money };

interface AccountTotalBalanceLayoutProps {
  balance: AccountTotalBalanceState;
  isCurrent: boolean;
}

/**
 * While the active account is read its addresses are being scanned; another
 * account in the list is read only once the list shows it, so until then it
 * is "Not loaded yet". A failed read is "Balance unknown". None of them is 0.
 */
export function AccountTotalBalanceLayout({ balance, isCurrent }: AccountTotalBalanceLayoutProps) {
  if (balance.state === 'known') {
    return (
      <styled.span textStyle="label.02" data-testid="account-total-balance">
        <PrivateText>{formatCurrency(balance.value)}</PrivateText>
      </styled.span>
    );
  }
  if (balance.state === 'error') {
    return (
      <styled.span textStyle="label.02" data-testid="account-total-balance-unknown">
        Balance unknown
      </styled.span>
    );
  }
  return (
    <styled.span
      className={shimmerStyles}
      textStyle="label.02"
      data-state="loading"
      data-testid="account-total-balance-loading"
    >
      {isCurrent ? 'Scanning addresses' : 'Not loaded yet'}
    </styled.span>
  );
}
