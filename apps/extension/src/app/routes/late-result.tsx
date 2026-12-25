import { useLocation, useNavigate } from 'react-router';

import { Flex, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { outcomeUnknownText, resultText } from '@shared/cat21/outcome-unknown';
import { RouteUrls } from '@shared/route-urls';

import { useSendOutcome } from './hooks/use-send-outcome';

/** The result of a send whose own page was gone by then: it has no amount and no recipient. */
export function LateResult() {
  const { state } = useLocation();
  const { isElsewhere } = useSendOutcome();
  const navigate = useNavigate();
  return (
    <Flex alignItems="center" flexDirection="column" gap="space.04" p="space.05" width="100%">
      <styled.h1 textAlign="center" textStyle="heading.05">
        {state.late === 'sent' ? resultText.sent : resultText.failed}
      </styled.h1>
      {state.txid && (
        <styled.p overflowWrap="anywhere" textAlign="center" textStyle="body.02">
          {state.txid}
        </styled.p>
      )}
      {isElsewhere && (
        <styled.p textAlign="center" textStyle="body.02">
          {outcomeUnknownText.elsewhere}
        </styled.p>
      )}
      <Button mt="space.03" fullWidth maxWidth="340px" onClick={() => navigate(RouteUrls.Home)}>
        Go home
      </Button>
    </Flex>
  );
}
