import type { ReactNode } from 'react';

import { Box, Stack, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the person's setting to hide amounts.
import { PrivateText } from '@app/components/privacy/private-text';

interface TokenOverviewProps {
  icon: ReactNode;
  availableBalance: Money;
  symbol?: string;
  // HACK -- Cat21: null without a price. Upstream: fiatBalance: Money;
  fiatBalance: Money | null;
  actions?: ReactNode;
}

export function TokenOverview({
  icon,
  availableBalance,
  symbol,
  fiatBalance,
  actions,
}: TokenOverviewProps) {
  return (
    <Stack
      bg="ink.background-primary"
      alignItems="center"
      justifyContent="center"
      p="space.05"
      gap="space.03"
      data-testid="token-overview"
    >
      <Box>{icon}</Box>
      <Stack gap="space.00" alignItems="center">
        <styled.div textStyle="heading.03" data-testid="token-overview-amount">
          <PrivateText>{formatCurrency(availableBalance, { showCurrency: false })}</PrivateText>
          {symbol && <styled.span color="ink.text-subdued"> {symbol}</styled.span>}
        </styled.div>
        {/* HACK -- Cat21: no value in dollars without a price. */}
        {fiatBalance && (
          <styled.div
            textStyle="label.01"
            color="ink.text-primary"
            data-testid="token-overview-fiat-amount"
          >
            <PrivateText>{formatCurrency(fiatBalance)}</PrivateText>
            {` $${Math.round(fiatBalance.amount.toNumber() / 100).toLocaleString('en-US')}`}
          </styled.div>
        )}
      </Stack>
      {actions}
    </Stack>
  );
}
