import type { ReactNode } from 'react';

import { Box, styled } from 'leather-styles/jsx';

import {
  type ActivityView,
  formatPriceChangeText,
  getPriceChangeColor,
} from '@leather.io/features';
import type { Money } from '@leather.io/models';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: a failed read's reason without the account in its URL.
import { readFailureReason } from '@app/common/read-failure-reason';

import { ActivityItem } from '../activity-list/components/activity-item';
import { TokenDetailsActionsRow } from './components/token-details-actions';
import { TokenDetailsRow } from './components/token-details-row';
import { TokenDetailsScreen } from './components/token-details-screen';
import { TokenDetailsSection } from './components/token-details-section';
import { TokenOverview } from './components/token-overview';

interface TokenDetailsLayoutProps {
  icon: ReactNode;
  title: string;
  symbol: string;
  receivePath: string;
  availableBalance: Money;
  // HACK -- Cat21: null without a price. Upstream: fiatBalance: Money;
  fiatBalance: Money | null;
  name: string;
  // HACK -- Cat21: null when no price is known. Upstream: price?: Money;
  price?: Money | null;
  /* HACK -- Cat21: undefined when the 24h change could not be read. Upstream:
  changePercent: number;
  */
  changePercent: number | undefined;
  priceChangeDelta?: string;
  layer: string;
  contractDetails?: string;
  descriptionText?: string;
  balancesContent?: ReactNode;
  /* HACK -- Cat21: or the reason the activity read failed. Upstream:
  activity: ActivityView[];
  */
  activity: ActivityView[] | { unavailable: string };
}

export function TokenDetailsLayout({
  icon,
  title,
  symbol,
  receivePath,
  availableBalance,
  fiatBalance,
  name,
  price,
  changePercent,
  priceChangeDelta,
  layer,
  contractDetails = '—',
  descriptionText,
  balancesContent,
  activity,
}: TokenDetailsLayoutProps) {
  return (
    <TokenDetailsScreen
      title={title}
      overview={
        <TokenOverview
          icon={icon}
          availableBalance={availableBalance}
          symbol={symbol}
          fiatBalance={fiatBalance}
          actions={<TokenDetailsActionsRow receivePath={receivePath} />}
        />
      }
    >
      {descriptionText ? (
        <TokenDetailsSection title="Description">
          <Box px="space.05" pb="space.03">
            <styled.p textStyle="body.02" margin="0">
              {descriptionText}
            </styled.p>
          </Box>
        </TokenDetailsSection>
      ) : null}

      <TokenDetailsSection title="Token details">
        <TokenDetailsRow label="Name" value={name} testId="token-details-name" />
        {/* HACK -- Cat21: no rows about a price that is not known. */}
        {price !== null && (
          <>
            <TokenDetailsRow
              label="Price"
              value={price ? formatCurrency(price) : '—'}
              testId="token-details-price"
            />
            <TokenDetailsRow
              label="Price change (24hr)"
              value={
                /* HACK -- Cat21: "Unknown" for a change that could not be read. Upstream:
                <styled.span textStyle="caption.01" color={getPriceChangeColor(changePercent)}>
                  {formatPriceChangeText({ changePercent, priceChangeDelta })}
                </styled.span>
                */
                changePercent === undefined ? (
                  <styled.span textStyle="caption.01" color="ink.text-subdued">
                    Unknown
                  </styled.span>
                ) : (
                  <styled.span textStyle="caption.01" color={getPriceChangeColor(changePercent)}>
                    {formatPriceChangeText({ changePercent, priceChangeDelta })}
                  </styled.span>
                )
              }
              testId="token-details-price-change"
            />
          </>
        )}
        <TokenDetailsRow label="Layer" value={layer} testId="token-details-layer" />
        <TokenDetailsRow label="Contract details" value={contractDetails} />
      </TokenDetailsSection>

      {balancesContent ? (
        <TokenDetailsSection title="Balances">{balancesContent}</TokenDetailsSection>
      ) : null}

      {/* HACK -- Cat21: a failed activity read says so, with its reason, instead
          of looking like an account with no activity. Upstream:
      {activity.length > 0 ? (
      */}
      {'unavailable' in activity ? (
        <TokenDetailsSection title="Activity">
          <Box px="space.05" pb="space.03" data-testid="token-details-activity-unavailable">
            <styled.p textStyle="label.02" margin="0">
              Activity unavailable
            </styled.p>
            <styled.p
              textStyle="caption.02"
              color="ink.text-subdued"
              margin="0"
              overflowWrap="anywhere"
            >
              Reason: {readFailureReason(activity.unavailable)}
            </styled.p>
          </Box>
        </TokenDetailsSection>
      ) : null}
      {!('unavailable' in activity) && activity.length > 0 ? (
        <TokenDetailsSection title="Activity">
          {activity.map(item => (
            <ActivityItem key={item.key} item={item} formatCurrency={formatCurrency} />
          ))}
        </TokenDetailsSection>
      ) : null}
    </TokenDetailsScreen>
  );
}
