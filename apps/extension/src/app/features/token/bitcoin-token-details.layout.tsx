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

import { TokenDetailsBalanceItem } from './components/token-details-balance-item';
import { TokenDetailsLayout, type UnavailableActivity } from './token-details.layout';

/* HACK -- Cat21: the data-testid prefix of an unchecked address type. */
const btcDetailsUncheckedPrefix = 'btc-details-unchecked';

interface BalanceEntry {
  title: string;
  address?: string;
  btcBalance: Money;
  /* HACK -- Cat21: undefined while no price is known. */
  fiatBalance: Money | undefined;
  /* HACK -- Cat21: the coins of this address type the cat probe could not
     check; while there are any, its available amount is not known. */
  unchecked: readonly { cause: string }[];
  onPressAddress?(): void;
  onPressRow?(): void;
}

interface BitcoinTokenDetailsLayoutProps {
  icon: ReactNode;
  totalBalance: Money;
  /* HACK -- Cat21: both undefined while no price is known. */
  fiatBalance: Money | undefined;
  price: Money | undefined;
  /* HACK -- Cat21: false on a network whose coins have no value in dollars. */
  hasPriceRows: boolean;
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
  activity: ActivityView[] | UnavailableActivity;
}

export function BitcoinTokenDetailsLayout({
  icon,
  totalBalance,
  fiatBalance,
  price,
  hasPriceRows,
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
      symbol="BTC"
      receivePath={`/${RouteUrls.ReceiveBtc}`}
      availableBalance={totalBalance}
      fiatBalance={fiatBalance}
      name="Bitcoin (BTC)"
      hasPriceRows={hasPriceRows}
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
                  formatCurrency(balance.btcBalance, { preset: 'pad-decimals' })
                )
              }
              rightBottom={
                balance.unchecked.length > 0 || !balance.fiatBalance
                  ? undefined
                  : formatCurrency(balance.fiatBalance)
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
