import { useNavigate } from 'react-router';

import { Box, Flex } from 'leather-styles/jsx';

import { Button, Callout } from '@leather.io/ui';

import { sayLimitsAreChecked } from '@shared/cat21-limits-messages';
import { logger } from '@shared/logger';
import { RouteUrls } from '@shared/route-urls';

import { connectForLimits, useAgentLimits } from '@app/store/agent-policy/use-agent-limits';

const CHECK_LIMITS =
  'Agent mode is off. An earlier version could lose changes to your spending limits. Please check them, then turn agent mode on again.';

interface AgentLimitsNoticeProps {
  accountKey: string;
  /** Whether it leads to the limits page; that page itself shows it without. */
  opensLimits?: boolean;
}

/**
 * Asks the person to check the spending limits of this account. It stays until the
 * limits are saved or the person closes it: the service worker keeps that, so a close
 * that could not be stored leaves it standing.
 */
export function AgentLimitsNotice({ accountKey, opensLimits = false }: AgentLimitsNoticeProps) {
  const navigate = useNavigate();
  const { shown } = useAgentLimits(accountKey);
  if (shown.state !== 'read' || !shown.isToCheck) return null;
  return (
    <Box data-testid="cat21-check-limits">
      <Callout variant="warning">{CHECK_LIMITS}</Callout>
      <Flex gap="space.03" pt="space.02">
        {opensLimits ? (
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() => void navigate(RouteUrls.Cat21AgentPolicy)}
            data-testid="cat21-check-limits-open"
          >
            Open your spending limits
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() => {
            sayLimitsAreChecked(connectForLimits, accountKey).catch((error: unknown) =>
              logger.error('Closing the request to check the limits', error)
            );
          }}
          data-testid="cat21-check-limits-close"
        >
          Close
        </Button>
      </Flex>
    </Box>
  );
}
