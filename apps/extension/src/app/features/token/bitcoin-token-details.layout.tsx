import type { ReactNode } from 'react';

import { Box } from 'leather-styles/jsx';

import type { ActivityView } from '@leather.io/features';
import type { Money } from '@leather.io/models';

import { RouteUrls } from '@shared/route-urls';

import { formatCurrency } from '@app/common/currency-formatter';
import {
  UncheckedCoinsLine,
  uncheckedAmountText,
} from '@app/components/balance/unchecked-coins-line';
// HACK -- Cat21: the person's setting to hide amounts.
import { PrivateText } from '@app/components/privacy/private-text';

import { TokenDetailsBalanceItem } from './components/token-details-balance-item';
import { TokenDetailsLayout } from './token-details.layout';

/* HACK -- Cat21: the data-testid prefix of an unchecked address type. */
const btcDetailsUncheckedPrefix = 'btc-details-unchecked';

interface BalanceEntry {
  title: string;
  address?: string;
  btcBalance: Money;
  // HACK -- Cat21: null without a price. Upstream: fiatBalance: Money;
  fiatBalance: Money | null;
  /* HACK -- Cat21: the coins of this address type the cat probe could not
     check; while there are any, its available amount is not known. */
  unchecked: readonly { cause: string }[];
  onPressAddress?(): void;
  onPressRow?(): void;
}

interface BitcoinTokenDetailsLayoutProps {
  icon: ReactNode;
  totalBalance: Money;
  /* HACK -- Cat21: null when no price is known. Upstream:
  fiatBalance: Money;
  price: Money;
  */
  fiatBalance: Money | null;
  price: Money | null;
  /* HACK -- Cat21: undefined when the 24h change could not be read. Upstream:
  changePercent: number;
  */
  changePercent: number | undefined;
  priceChangeDelta?: string;
  descriptionText: string;
  balances: BalanceEntry[];
  /* HACK -- Cat21: or the reason the activity read failed. Upstream:
  activity: ActivityView[];
  */
  activity: ActivityView[] | { unavailable: string };
}

export function BitcoinTokenDetailsLayout({
  icon,
  totalBalance,
  fiatBalance,
  price,
  changePercent,
  priceChangeDelta,
  descriptionText,
  balances,
  activity,
}: BitcoinTokenDetailsLayoutProps) {
  const uncheckedOfAll = balances.flatMap(balance => balance.unchecked);
  return (
    <TokenDetailsLayout
      icon={icon}
      title="Bitcoin"
      // HACK -- Cat21: upstream: symbol="BTC"
      receivePath={`/${RouteUrls.ReceiveBtc}`}
      availableBalance={totalBalance}
      fiatBalance={fiatBalance}
      name="Bitcoin (BTC)"
      price={price}
      changePercent={changePercent}
      priceChangeDelta={priceChangeDelta}
      layer="Layer 1 (Bitcoin)"
      descriptionText={descriptionText}
      balancesContent={
        <>
          {/* HACK -- Cat21: an address type with an unchecked coin reads
              "Unknown", never a number; why and "Try again" sit below the
              rows, outside the pressable row. Upstream:
          {balances.map(balance => (
            <TokenDetailsBalanceItem
              key={balance.title}
              title={balance.title}
              address={balance.address}
              rightTop={formatCurrency(balance.btcBalance, { preset: 'pad-decimals' })}
              rightBottom={formatCurrency(balance.fiatBalance)}
              onPressAddress={balance.onPressAddress}
              onPressRow={balance.onPressRow}
            />
          ))}
          */}
          {balances.map(balance => (
            <TokenDetailsBalanceItem
              key={balance.title}
              title={balance.title}
              address={balance.address}
              rightTop={
                balance.unchecked.length > 0 ? (
                  <span data-testid={`${btcDetailsUncheckedPrefix}-${balance.title}`}>
                    {uncheckedAmountText}
                  </span>
                ) : (
                  <PrivateText>
                    {formatCurrency(balance.btcBalance, { preset: 'pad-decimals' })}
                  </PrivateText>
                )
              }
              rightBottom={
                balance.unchecked.length > 0 || !balance.fiatBalance ? undefined : (
                  <PrivateText>{formatCurrency(balance.fiatBalance)}</PrivateText>
                )
              }
              onPressAddress={balance.onPressAddress}
              onPressRow={balance.onPressRow}
            />
          ))}
          {uncheckedOfAll.length > 0 ? (
            <Box px="space.05" pb="space.03">
              <UncheckedCoinsLine
                unchecked={uncheckedOfAll}
                testIdPrefix={btcDetailsUncheckedPrefix}
              />
            </Box>
          ) : null}
        </>
      }
      activity={activity}
    />
  );
}
