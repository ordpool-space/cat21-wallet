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

/* HACK -- Cat21: a price or a change that is not known. */
const unknownValue = (
  <styled.span textStyle="caption.01" color="ink.text-subdued">
    Unknown
  </styled.span>
);

/* HACK -- Cat21: an activity that could not be read, with why. */
export interface UnavailableActivity {
  unavailable: string;
  onRetry(): void;
}

interface TokenDetailsLayoutProps {
  icon: ReactNode;
  title: string;
  symbol: string;
  receivePath: string;
  availableBalance: Money;
  /* HACK -- Cat21: undefined while no price is known. */
  fiatBalance: Money | undefined;
  name: string;
  /* HACK -- Cat21: false where the asset has no value in dollars; the page then
     has no price rows, rather than an unknown price. */
  hasPriceRows: boolean;
  price?: Money;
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
  activity: ActivityView[] | UnavailableActivity;
  isBuyEnabled?: boolean;
}

export function TokenDetailsLayout({
  icon,
  title,
  symbol,
  receivePath,
  availableBalance,
  fiatBalance,
  name,
  hasPriceRows,
  price,
  changePercent,
  priceChangeDelta,
  layer,
  contractDetails = '—',
  descriptionText,
  balancesContent,
  activity,
  isBuyEnabled = true,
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
          hasFiatLine={hasPriceRows}
          actions={<TokenDetailsActionsRow receivePath={receivePath} isBuyEnabled={isBuyEnabled} />}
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
        {hasPriceRows ? (
          <>
            <TokenDetailsRow
              label="Price"
              /* HACK -- Cat21: "Unknown", as the change below. Upstream: a dash. */
              value={price ? formatCurrency(price) : unknownValue}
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
                  unknownValue
                ) : (
                  <styled.span textStyle="caption.01" color={getPriceChangeColor(changePercent)}>
                    {formatPriceChangeText({ changePercent, priceChangeDelta })}
                  </styled.span>
                )
              }
              testId="token-details-price-change"
            />
          </>
        ) : null}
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
            <styled.button
              type="button"
              textStyle="label.03"
              textDecoration="underline"
              cursor="pointer"
              onClick={() => activity.onRetry()}
              data-testid="token-details-activity-retry"
            >
              Try again
            </styled.button>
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
