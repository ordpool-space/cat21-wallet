import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { css, cx } from 'leather-styles/css';
import { Box, Flex, styled } from 'leather-styles/jsx';

import { Flag, InfoCircleIcon, SkeletonLoader, shimmerStyles } from '@leather.io/ui';

import { formatCurrency } from '@app/common/currency-formatter';
import { useViewportMinWidth } from '@app/common/hooks/use-media-query';
import { useScaleText } from '@app/common/hooks/use-scale-text';
import {
  BalanceNotKnownLine,
  failedReadReason,
} from '@app/components/balance/balance-not-known-line';
import { emptyAmountPlaceholder } from '@app/components/balance/constants';
import { DollarsLine } from '@app/components/balance/dollars-line';
import { PrivateTextLayout } from '@app/components/privacy/private-text.layout';
import { NetworkSwitcherBadge } from '@app/pages/settings/components/network-switcher';
import { BasicTooltip } from '@app/ui/components/tooltip/basic-tooltip';

import { useHomePageState } from '../use-home-page-state';

const totalBalanceTooltipLabel =
  'Your total tokens on chain. Includes both available and locked amounts.';

export function AccountCard() {
  /* HACK -- Cat21: also "Try again" for a total that could not be read. Upstream:
  const { totalBalance, availableBalance, stxAccountBalance, isPrivateMode, togglePrivateMode } =
    useHomePageState();
  */
  const { totalBalance, availableBalance, balanceRetry, isPrivateMode, togglePrivateMode } =
    useHomePageState();
  const scaleTextRef = useScaleText();
  const isAtLeastMd = useViewportMinWidth('md');

  const tooltipVariant = isAtLeastMd ? 'md' : 'sm';
  const isLoadingBalance = totalBalance.state === 'loading' || availableBalance.state === 'loading';
  /* HACK -- Cat21: bitcoin first, with its value in dollars below. Upstream:
  const totalBalanceMoney = totalBalance.value;
  */
  const totalBalanceMoney = totalBalance.value?.btc;
  const totalBalanceDollars = totalBalance.value?.quote;
  const totalBalanceFormatted =
    totalBalance.state !== 'success'
      ? emptyAmountPlaceholder
      : formatCurrency(totalBalance.value.btc);

  return (
    <Flex direction="column" rounded="md">
      <Flex justifyContent="space-between">
        <Box>
          <BasicTooltip side="right" variant={tooltipVariant} label={totalBalanceTooltipLabel}>
            <Flag
              reverse
              spacing="space.01"
              img={<InfoCircleIcon color="ink.text-subdued" display="inline" variant="small" />}
            >
              <styled.h2 textStyle="label.02">Total balance</styled.h2>
            </Flag>
          </BasicTooltip>
        </Box>
        <NetworkSwitcherBadge />
      </Flex>
      <Flex flexDir={{ base: 'column', md: 'row' }} justify="space-between">
        <Box width="100%" pt="space.02">
          {/* HACK -- Cat21: a total that could not be read says so, with why and
              "Try again", never an amount. */}
          {totalBalance.state === 'error' ? (
            <BalanceNotKnownLine
              label="Balance unknown"
              reason={failedReadReason(totalBalance.errorMessage)}
              isRetrying={balanceRetry.isRetrying}
              onRetry={balanceRetry.retry}
              labelTextStyle="heading.05"
              testIdPrefix={SharedComponentsSelectors.AccountCardBalanceText}
            />
          ) : (
            /* HACK -- Cat21: the height of the amount and of the dollars below it, and a size in
               which every digit fits. Upstream: height="46px" and textStyle="heading.02". */
            <SkeletonLoader width="200px" height="54px" isLoading={isLoadingBalance}>
              <Flex direction="column">
                <styled.h1
                  textStyle="heading.02"
                  data-state={isLoadingBalance ? 'loading' : undefined}
                  className={cx(
                    shimmerStyles,
                    css({
                      /* HACK -- Cat21: while amounts are hidden, nothing looks like something. */
                      color:
                        isPrivateMode ||
                        (totalBalanceMoney?.amount && totalBalanceMoney.amount.toNumber() > 0)
                          ? 'ink.text-primary'
                          : 'ink.text-non-interactive',
                    })
                  )}
                  data-testid={SharedComponentsSelectors.AccountCardBalanceText}
                  style={{
                    whiteSpace: 'nowrap',
                    display: 'inline-block',
                    transformOrigin: 'left center',
                    maxWidth: '100%',
                  }}
                  ref={scaleTextRef}
                >
                  <PrivateTextLayout
                    isPrivate={isPrivateMode}
                    onShowValue={togglePrivateMode}
                    display="inline-block"
                    overflow="hidden"
                  >
                    {totalBalanceFormatted}
                  </PrivateTextLayout>
                </styled.h1>
                {/* HACK -- Cat21: the value in dollars, small below. */}
                <DollarsLine testId={SharedComponentsSelectors.AccountCardBalanceDollars}>
                  {totalBalanceDollars && (
                    <PrivateTextLayout isPrivate={isPrivateMode}>
                      {formatCurrency(totalBalanceDollars)}
                    </PrivateTextLayout>
                  )}
                </DollarsLine>
              </Flex>
            </SkeletonLoader>
          )}
        </Box>
      </Flex>
    </Flex>
  );
}
