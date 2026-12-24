import { useLocation, useNavigate } from 'react-router';

import get from 'lodash.get';

// HACK -- Cat21: `Button` for the way home.
import { Button, Sheet, SheetHeader } from '@leather.io/ui';

import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

import { useOnMount } from '@app/common/hooks/use-on-mount';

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
  const isOutcomeUnknown = get(state, 'isOutcomeUnknown') === true;

  const layout = isOutcomeUnknown ? (
    <BroadcastErrorLayout
      my="space.05"
      textAlign="center"
      errorPayload={null}
      title={outcomeUnknownText.title}
      body={outcomeUnknownText.body}
    >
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
