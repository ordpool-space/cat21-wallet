import { Suspense } from 'react';

import { Box, Stack, StackProps } from 'leather-styles/jsx';

import { Tabs } from '@leather.io/ui';

import { analytics } from '@shared/utils/analytics';

import { LoadingSpinner } from '@app/components/loading-spinner';

// HACK -- Cat21: exported, the fee page asks which tab is open. Upstream:
// enum CustomFeeTabs {
export enum CustomFeeTabs {
  Recommended = 'recommended',
  Custom = 'custom',
}

interface ChooseFeeTabsProps extends StackProps {
  customFee: React.JSX.Element;
  /* HACK -- Cat21: the page holds the open tab, so it stays open while the fees
     load again. Upstream:
  defaultToCustomFee: boolean;
  */
  isCustomTab: boolean;
  feesList: React.JSX.Element;
  // HACK -- Cat21: a typed rate counts only on its own tab.
  onTabChange(tab: string): void;
}
export function ChooseFeeTabs(props: ChooseFeeTabsProps) {
  /* HACK -- Cat21: Upstream:
  const { customFee, defaultToCustomFee, feesList, ...rest } = props;
  */
  const { customFee, isCustomTab, feesList, onTabChange, ...rest } = props;

  return (
    <Stack flexGrow={1} gap="space.04" mt="space.02" width="100%" {...rest}>
      <Tabs.Root
        /* HACK -- Cat21: see the props. Upstream:
        defaultValue={defaultToCustomFee ? CustomFeeTabs.Custom : CustomFeeTabs.Recommended}
        */
        value={isCustomTab ? CustomFeeTabs.Custom : CustomFeeTabs.Recommended}
        /* HACK -- Cat21: Upstream:
        onValueChange={tab => analytics.page('view', 'custom-fee-tab-' + tab)}
        */
        onValueChange={tab => {
          analytics.page('view', 'custom-fee-tab-' + tab);
          onTabChange(tab);
        }}
      >
        <Tabs.List>
          <Tabs.Trigger value={CustomFeeTabs.Recommended} data-testid="tab-recommended">
            Recommended
          </Tabs.Trigger>
          <Tabs.Trigger value="custom" data-testid="tab-custom">
            Custom
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value={CustomFeeTabs.Recommended}>
          <Suspense fallback={<LoadingSpinner pb="space.10" />}>
            <Box mt="space.05">{feesList}</Box>
          </Suspense>
        </Tabs.Content>
        <Tabs.Content value={CustomFeeTabs.Custom}>
          <Suspense fallback={<LoadingSpinner pb="72px" />}>
            <Box mt="space.05" width="100%">
              {customFee}
            </Box>
          </Suspense>
        </Tabs.Content>
      </Tabs.Root>
    </Stack>
  );
}
