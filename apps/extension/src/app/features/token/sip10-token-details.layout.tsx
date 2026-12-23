import type { ReactNode } from 'react';

import type { ActivityView } from '@leather.io/features';
import type { Money } from '@leather.io/models';

import { RouteUrls } from '@shared/route-urls';

import { TokenDetailsLayout } from './token-details.layout';

interface Sip10TokenDetailsLayoutProps {
  icon: ReactNode;
  name: string;
  symbol: string;
  availableBalance: Money;
  fiatBalance: Money;
  price?: Money;
  /* HACK -- Cat21: undefined when the 24h change could not be read. Upstream:
  changePercent: number;
  */
  changePercent: number | undefined;
  priceChangeDelta?: string;
  descriptionText: string;
  contractDetails: string;
  activity: ActivityView[];
}

export function Sip10TokenDetailsLayout({
  icon,
  name,
  symbol,
  availableBalance,
  fiatBalance,
  price,
  changePercent,
  priceChangeDelta,
  descriptionText,
  contractDetails,
  activity,
}: Sip10TokenDetailsLayoutProps) {
  return (
    <TokenDetailsLayout
      icon={icon}
      title={name}
      symbol={symbol}
      receivePath={`/${RouteUrls.ReceiveStx}`}
      availableBalance={availableBalance}
      fiatBalance={fiatBalance}
      name={`${name} (${symbol})`}
      // HACK -- Cat21: this asset has price rows on every network.
      hasPriceRows
      price={price}
      changePercent={changePercent}
      priceChangeDelta={priceChangeDelta}
      layer="Layer 2 (Stacks)"
      contractDetails={contractDetails}
      descriptionText={descriptionText}
      activity={activity}
    />
  );
}
