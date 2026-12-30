import type { ReactNode } from 'react';

import { Box, Stack, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the person's setting to hide amounts.
import { PrivateText } from '@app/components/privacy/private-text';

interface TokenOverviewProps {
  icon: ReactNode;
  availableBalance: Money;
  // HACK -- Cat21: the amount has its unit. Upstream: symbol?: string;
  // HACK -- Cat21: null without a price. Upstream: fiatBalance: Money;
  fiatBalance: Money | null;
  actions?: ReactNode;
}

export function TokenOverview({
  icon,
  availableBalance,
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
          {/* HACK -- Cat21: the unit tells the size, so it is hidden with the amount. Upstream:
          {formatCurrency(availableBalance, { showCurrency: false })}
          {symbol && <styled.span color="ink.text-subdued"> {symbol}</styled.span>}
          */}
          <PrivateText>{formatCurrency(availableBalance)}</PrivateText>
        </styled.div>
        {/* HACK -- Cat21: no value in dollars without a price. */}
        {fiatBalance && (
          <styled.div
            textStyle="label.01"
            color="ink.text-primary"
            data-testid="token-overview-fiat-amount"
          >
            <PrivateText>{formatCurrency(fiatBalance)}</PrivateText>
          </styled.div>
        )}
      </Stack>
      {actions}
    </Stack>
  );
}
