import { Navigate, useLocation } from 'react-router';

import get from 'lodash.get';

// HACK -- Cat21: see its use below.
import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { RouteUrls } from '@shared/route-urls';

import { GenericError, GenericErrorListItem } from '@app/components/generic-error/generic-error';
import { useSendOutcome } from '@app/routes/hooks/use-send-outcome';
import { LateResult } from '@app/routes/late-result';

const helpTextList = [
  <GenericErrorListItem key={1} text="Please report issue to requesting app" />,
];

function useRequestErrorState() {
  const location = useLocation();
  const message = get(location.state, 'message') as string;
  const title = get(location.state, 'title') as string;

  // HACK -- Cat21: an end the site has no part in (`noSignatureState`) asks for no report.
  const isToReport = get(location.state, 'isToReport') !== false;

  return { isToReport, message, title };
}

export function RequestError() {
  const { isToReport, message, title } = useRequestErrorState();

  const { outcome, isElsewhere } = useSendOutcome();

  // HACK -- Cat21: a transaction that may be out is no error, and no fault of the app. The words
  // are its own: after an unlock the page knows only that the outcome is unknown.
  if (outcome === 'unknown')
    return (
      <GenericError body={outcomeUnknownText.body} imageAlt="" title={outcomeUnknownText.title}>
        {isElsewhere && outcomeUnknownText.elsewhere}
      </GenericError>
    );
  if (outcome === 'late') return <LateResult />;
  // HACK -- Cat21: without an outcome the page has nothing to say.
  if (outcome === 'none') return <Navigate to={RouteUrls.Home} replace />;

  return (
    <GenericError
      body={message}
      helpTextList={isToReport ? helpTextList : undefined}
      title={title}
    />
  );
}
