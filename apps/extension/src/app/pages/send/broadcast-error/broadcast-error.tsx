import { Navigate, useLocation, useNavigate } from 'react-router';

import { styled } from 'leather-styles/jsx';
import get from 'lodash.get';

// HACK -- Cat21: `Button` for the way home.
import { Button, Sheet, SheetHeader } from '@leather.io/ui';

import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

import { useOnMount } from '@app/common/hooks/use-on-mount';
// HACK -- Cat21: see its use below.
import { useSendOutcome } from '@app/routes/hooks/use-send-outcome';
import { LateResult } from '@app/routes/late-result';

import { BroadcastErrorLayout } from './components/broadcast-error.layout';

interface Props {
  showInSheet?: boolean;
}

export function BroadcastError({ showInSheet = false }: Props) {
  const { state } = useLocation();
  const navigate = useNavigate();

  const msg = get(state, 'error.message', 'Unknown error response');
  const title = get(state, 'title', 'There was an error broadcasting your transaction');
  const body = get(state, 'body', 'Unable to broadcast transaction');

  useOnMount(() => analytics.track('bitcoin_contract_error', { msg }));

  // HACK -- Cat21: a transaction that may be out is not called an error: who reads only
  // the heading would send again.
  const { outcome, isElsewhere } = useSendOutcome();
  const isOutcomeUnknown = outcome === 'unknown';

  // HACK -- Cat21: without an outcome the page does not say that a send failed.
  if (outcome === 'none') return <Navigate to={RouteUrls.Home} replace />;

  if (outcome === 'late') return <LateResult />;

  const layout = isOutcomeUnknown ? (
    <BroadcastErrorLayout
      my="space.05"
      textAlign="center"
      errorPayload={null}
      title={outcomeUnknownText.title}
      body={outcomeUnknownText.body}
    >
      {state.txid && (
        <styled.p mt="space.04" overflowWrap="anywhere" textAlign="center" textStyle="body.02">
          {state.txid}
        </styled.p>
      )}
      {isElsewhere && (
        <styled.p mt="space.04" textAlign="center" textStyle="body.02">
          {outcomeUnknownText.elsewhere}
        </styled.p>
      )}
      <Button mt="space.06" fullWidth maxWidth="340px" onClick={() => navigate(RouteUrls.Home)}>
        Go home
      </Button>
    </BroadcastErrorLayout>
  ) : (
    <BroadcastErrorLayout
      my="space.05"
      textAlign="center"
      errorPayload={msg}
      title={title}
      body={body}
    />
  );

  if (showInSheet) {
    return (
      <Sheet
        // HACK -- Cat21: see `isOutcomeUnknown`. Upstream: header={<SheetHeader title="Error" />}
        header={<SheetHeader title={isOutcomeUnknown ? undefined : 'Error'} />}
        isShowing
        onClose={() => navigate(RouteUrls.Home)}
      >
        {layout}
      </Sheet>
    );
  }

  return layout;
}
