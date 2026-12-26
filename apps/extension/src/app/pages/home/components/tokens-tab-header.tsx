import { useNavigate } from 'react-router';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { Box, Flex, styled } from 'leather-styles/jsx';

import {
  Flag,
  IconButton,
  InfoCircleIcon,
  SettingsSliderIcon,
  SkeletonLoader,
} from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';

import { formatCurrency } from '@app/common/currency-formatter';
import {
  BalanceNotKnownLine,
  failedReadReason,
  uncheckedCoinsReason,
} from '@app/components/balance/balance-not-known-line';
import { emptyAmountPlaceholder } from '@app/components/balance/constants';
import { PrivateTextLayout } from '@app/components/privacy/private-text.layout';
import { BasicTooltip } from '@app/ui/components/tooltip/basic-tooltip';

import { useHomePageState } from '../use-home-page-state';

const availableBalanceTooltipLabel =
  'The amount of tokens available to send, excluding any locked amounts.';

/* HACK -- Cat21: the available balance in the states it can be in. A failed
   read and a coin the cat probe could not check each say so, with why and
   "Try again"; none of them shows an amount. */
function AvailableBalanceValue() {
  const { availableBalance, balanceRetry, isPrivateMode, togglePrivateMode } = useHomePageState();
  if (availableBalance.state === 'error') {
    return (
      <BalanceNotKnownLine
        label="Balance unknown"
        reason={failedReadReason(availableBalance.errorMessage)}
        isRetrying={balanceRetry.isRetrying}
        onRetry={balanceRetry.retry}
        labelTextStyle="heading.05"
        testIdPrefix={HomePageSelectors.AvailableBalance}
      />
    );
  }
  if (availableBalance.state === 'success' && availableBalance.value.state === 'unchecked') {
    return (
      <BalanceNotKnownLine
        label="Unknown"
        reason={uncheckedCoinsReason(
          availableBalance.value.uncheckedCount,
          availableBalance.value.causes
        )}
        isRetrying={balanceRetry.isRetrying}
        onRetry={balanceRetry.retry}
        labelTextStyle="heading.05"
        testIdPrefix={HomePageSelectors.AvailableBalance}
      />
    );
  }
  const known =
    availableBalance.state === 'success' && availableBalance.value.state === 'known'
      ? availableBalance.value.value
      : null;
  return (
    <SkeletonLoader width="150px" height="28px" isLoading={availableBalance.state === 'loading'}>
      <styled.h2 textStyle="heading.05" data-testid={HomePageSelectors.AvailableBalance}>
        <PrivateTextLayout
          isPrivate={isPrivateMode}
          onShowValue={togglePrivateMode}
          display="inline-block"
        >
          {known ? formatCurrency(known) : emptyAmountPlaceholder}
        </PrivateTextLayout>
      </styled.h2>
    </SkeletonLoader>
  );
}

export function TokensTabHeader() {
  const navigate = useNavigate();
  /* HACK -- Cat21: the value says its own state (`AvailableBalanceValue`). Upstream:
  const { availableBalance, isPrivateMode, togglePrivateMode } = useHomePageState();

  const isLoadingBalance = availableBalance.state === 'loading';
  const availableBalanceFormatted =
    availableBalance.state !== 'success'
      ? emptyAmountPlaceholder
      : formatCurrency(availableBalance.value);
  */

  return (
    <Flex justifyContent="space-between" alignItems="flex-start">
      <Box>
        <BasicTooltip side="right" label={availableBalanceTooltipLabel}>
          <Flag
            reverse
            spacing="space.01"
            img={<InfoCircleIcon color="ink.text-subdued" display="inline" variant="small" />}
          >
            <styled.span textStyle="label.02">Available</styled.span>
          </Flag>
        </BasicTooltip>
        <Box pt="space.01">
          {/* HACK -- Cat21: Upstream:
          <SkeletonLoader width="150px" height="28px" isLoading={isLoadingBalance}>
            <styled.h2 textStyle="heading.05" data-testid={HomePageSelectors.AvailableBalance}>
              <PrivateTextLayout
                isPrivate={isPrivateMode}
                onShowValue={togglePrivateMode}
                display="inline-block"
              >
                {availableBalanceFormatted}
              </PrivateTextLayout>
            </styled.h2>
          </SkeletonLoader>
          */}
          <AvailableBalanceValue />
        </Box>
      </Box>
      <IconButton
        data-testid={HomePageSelectors.ManageTokensBtn}
        icon={<SettingsSliderIcon variant="small" />}
        onClick={() => navigate(RouteUrls.ManageTokens)}
        width="40px"
        height="40px"
      />
    </Flex>
  );
}
