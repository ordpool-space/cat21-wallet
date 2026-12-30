import { Route, useNavigate } from 'react-router';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { Flex } from 'leather-styles/jsx';

import { RouteUrls } from '@shared/route-urls';

import { whenPageMode } from '@app/common/utils';
import { ActivityList } from '@app/features/activity-list/activity-list';
import { ActivityListLegacy } from '@app/features/activity-list/activity-list-legacy';
import { AgentLimitsNotice } from '@app/features/agent-limits-notice/agent-limits-notice';
import { useFlags } from '@app/features/feature-flags';
import { FeedbackButton } from '@app/features/feedback-button/feedback-button';
import { Cat21List } from '@app/pages/cat21-list/cat21-list';
import { NotFoundContent } from '@app/pages/not-found/not-found';
import { homePageModalRoutes } from '@app/routes/app-routes';
import { ModalBackgroundWrapper } from '@app/routes/components/modal-background-wrapper';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { accountIdToSliceKey } from '@app/store/agent-policy/agent-policy.hooks';

import { AccountActions } from './components/account-actions-current/account-actions';
import { AccountCard } from './components/account-card';
import { HomeTabs } from './components/home-tabs';
// HACK -- Cat21: see `OpenSends` below.
import { OpenSends } from './components/open-sends';
import { Tokens } from './components/tokens';

function HomeNotFound() {
  const navigate = useNavigate();
  return <NotFoundContent onGoHome={() => navigate(RouteUrls.Home)} />;
}

const animationState = { hasPlayed: false };

interface HomeProps {
  isBackground?: boolean;
}

export function Home({ isBackground }: HomeProps) {
  const { activityRevamp } = useFlags();
  const accountId = useCurrentAccountId();
  /* HACK -- Cat21: the tab reads its cats once it is open. Upstream:
  const account = useAccountAddresses(accountId);
  useAccountCollectibles(account);
  */

  const shouldAnimate = !isBackground && !animationState.hasPlayed;
  if (shouldAnimate) {
    animationState.hasPlayed = true;
  }

  return (
    <Flex
      direction="column"
      data-testid={HomePageSelectors.HomePageContainer}
      px={['0', 'space.05']}
      pt="space.04"
      width="100%"
      bg="ink.1"
      animation={shouldAnimate ? 'fadein' : undefined}
      animationDuration={shouldAnimate ? '500ms' : undefined}
    >
      {/* HACK -- Cat21: closer together, so that Home with a line of dollars below each balance
          still fits on a small screen. Upstream:
      <Flex px={['space.05', 0]} pb="space.05" gap="space.05" direction="column">
      */}
      <Flex px={['space.05', 0]} pb="space.04" gap="space.04" direction="column">
        {/* HACK -- Cat21: the request to check this account's spending limits. */}
        <AgentLimitsNotice accountKey={accountIdToSliceKey(accountId)} opensLimits />
        <AccountCard />
        {/* HACK -- Cat21: what may have been sent is read before the button that sends. */}
        {!isBackground && <OpenSends />}
        <AccountActions />
        {/* HACK -- Cat21: the wallet advertises nothing here. */}
      </Flex>
      {/* HACK -- Cat21: the feedback button follows the tabs. Upstream:
      {whenPageMode({ full: <FeedbackButton />, popup: null })}
      */}
      <HomeTabs>
        <ModalBackgroundWrapper>
          <Route index element={<Tokens />} />
          <Route
            path={RouteUrls.Activity}
            element={activityRevamp ? <ActivityList /> : <ActivityListLegacy />}
          />
          {/* HACK -- Cat21: the cats of the account, as the page "My cats" lists them. Upstream:
          <Route path={RouteUrls.Collectibles} element={<Collectibles />} /> */}
          <Route
            path={RouteUrls.Collectibles}
            element={<Cat21List emptyText="No cats in this account yet." />}
          />
          {homePageModalRoutes}
          <Route path="*" element={<HomeNotFound />} />
        </ModalBackgroundWrapper>
      </HomeTabs>
      {whenPageMode({ full: <FeedbackButton />, popup: null })}
    </Flex>
  );
}
