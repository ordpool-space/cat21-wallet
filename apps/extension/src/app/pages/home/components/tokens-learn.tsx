import { useQuery } from '@tanstack/react-query';

import type { ResolvedLearnItem } from '@leather.io/cms';
import { LEATHER_GUIDES_URL, LEATHER_SBTC_URL, LEATHER_STACKING_URL } from '@leather.io/constants';
import { createLearnSectionQueryConfig } from '@leather.io/queries';

import { stacksSwitchedOff } from '@shared/stacks-switched-off';

import { getLearnIcon } from '@app/features/collectibles/components/learn-icon-map';
import { type LearnItem, LearnLayout } from '@app/features/collectibles/components/learn-layout';

const defaultItems: ResolvedLearnItem[] = [
  {
    label: 'Getting Started with Leather',
    iconKey: 'rocket-startup-launch',
    url: `${LEATHER_GUIDES_URL}/create-new-wallet`,
  },
  { label: 'What is sBTC?', iconKey: 'sbtc', url: LEATHER_SBTC_URL },
  { label: 'Learn more about stacking', iconKey: 'coins-stack', url: LEATHER_STACKING_URL },
];

/* HACK -- Cat21: Stacks off in cat21-wallet. The sBTC and Stacking guides are
   about Stacks, which this wallet does not offer. */
const stacksLearnUrls: string[] = [LEATHER_SBTC_URL, LEATHER_STACKING_URL];

function toLearnItems(items: ResolvedLearnItem[]): LearnItem[] {
  return items.map(item => ({
    title: item.label,
    url: item.url,
    icon: getLearnIcon(item.iconKey),
  }));
}

export function TokensLearn() {
  /* HACK -- Cat21: Stacks off in cat21-wallet. Leather's Sanity CMS is not
     asked; the section shows the bundled default items. Upstream:
  const { data } = useQuery(createLearnSectionQueryConfig('extension-tokens'));
  */
  const { data } = useQuery({
    ...createLearnSectionQueryConfig('extension-tokens'),
    enabled: false,
  });
  /* HACK -- Cat21: Stacks off in cat21-wallet, so no Stacks guide. Upstream:
  const items = toLearnItems(data ?? defaultItems);
  */
  const items = toLearnItems(
    (data ?? defaultItems).filter(item => !stacksSwitchedOff || !stacksLearnUrls.includes(item.url))
  );
  return <LearnLayout items={items} data-testid="tokens-learn" />;
}
