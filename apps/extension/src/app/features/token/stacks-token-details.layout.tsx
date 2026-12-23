import type { ReactNode } from 'react';

import type { ActivityView } from '@leather.io/features';
import type { Money } from '@leather.io/models';

import { RouteUrls } from '@shared/route-urls';

import { TokenDetailsLayout } from './token-details.layout';

interface StacksTokenDetailsLayoutProps {
  icon: ReactNode;
  availableBalance: Money;
  fiatBalance: Money;
  price: Money;
  /* HACK -- Cat21: undefined when the 24h change could not be read. Upstream:
  changePercent: number;
  */
  changePercent: number | undefined;
  priceChangeDelta?: string;
  descriptionText: string;
  activity: ActivityView[];
}

export function StacksTokenDetailsLayout({
  icon,
  availableBalance,
  fiatBalance,
  price,
  changePercent,
  priceChangeDelta,
  descriptionText,
  activity,
}: StacksTokenDetailsLayoutProps) {
  return (
    <TokenDetailsLayout
      icon={icon}
      title="Stacks"
      symbol="STX"
      receivePath={`/${RouteUrls.ReceiveStx}`}
      availableBalance={availableBalance}
      fiatBalance={fiatBalance}
      name="Stacks (STX)"
      // HACK -- Cat21: this asset has price rows on every network.
      hasPriceRows
      price={price}
      changePercent={changePercent}
      priceChangeDelta={priceChangeDelta}
      layer="Layer 2 (Stacks)"
      descriptionText={descriptionText}
      activity={activity}
    />
  );
}
