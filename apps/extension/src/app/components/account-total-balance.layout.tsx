import type { ReactNode } from 'react';

import { Flex, styled } from 'leather-styles/jsx';

import { formatCurrency } from '@app/common/currency-formatter';
import { DollarsLine } from '@app/components/balance/dollars-line';
import { PrivateText } from '@app/components/privacy/private-text';
import type { PricedAmount } from '@app/query/bitcoin/balance/btc-balance.query';

/* HACK -- Cat21: an account's total in the states it can be in. */
type AccountTotalBalanceState =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'known'; value: PricedAmount };

interface AccountTotalBalanceLayoutProps {
  balance: AccountTotalBalanceState;
  isCurrent: boolean;
}

const dollarsTestId = 'account-total-balance-dollars';

interface AccountBalanceLinesProps {
  children: ReactNode;
  dollars?: ReactNode;
  dollarsTestId: string;
}

/** The amount of an account in a list, or the words in its place, always on the first line. */
export function AccountBalanceLines({
  children,
  dollars,
  dollarsTestId,
}: AccountBalanceLinesProps) {
  return (
    <Flex direction="column" alignItems="flex-end">
      {children}
      <DollarsLine testId={dollarsTestId}>{dollars}</DollarsLine>
    </Flex>
  );
}

/**
 * While the active account is read its addresses are being scanned; another
 * account in the list is read only once the list shows it, so until then it
 * is "Not loaded yet". A failed read is "Balance unknown". None of them is 0.
 */
export function AccountTotalBalanceLayout({ balance, isCurrent }: AccountTotalBalanceLayoutProps) {
  if (balance.state === 'known') {
    return (
      <AccountBalanceLines
        dollarsTestId={dollarsTestId}
        dollars={
          balance.value.quote && <PrivateText>{formatCurrency(balance.value.quote)}</PrivateText>
        }
      >
        <styled.span textStyle="label.02" data-testid="account-total-balance">
          <PrivateText>{formatCurrency(balance.value.btc)}</PrivateText>
        </styled.span>
      </AccountBalanceLines>
    );
  }
  if (balance.state === 'error') {
    return (
      <AccountBalanceLines dollarsTestId={dollarsTestId}>
        <styled.span textStyle="label.02" data-testid="account-total-balance-unknown">
          Balance unknown
        </styled.span>
      </AccountBalanceLines>
    );
  }
  // The words stay whole and opaque: a shimmer mask fades their end, and a
  // still (a screenshot, a paused frame) then reads as cut off.
  return (
    <AccountBalanceLines dollarsTestId={dollarsTestId}>
      <styled.span
        textStyle="label.02"
        color="ink.text-subdued"
        data-state="loading"
        data-testid="account-total-balance-loading"
      >
        {isCurrent ? 'Scanning addresses' : 'Not loaded yet'}
      </styled.span>
    </AccountBalanceLines>
  );
}
