import { useLocation } from 'react-router';

import get from 'lodash.get';

import { GenericError, GenericErrorListItem } from '@app/components/generic-error/generic-error';

const helpTextList = [
  <GenericErrorListItem key={1} text="Please report issue to requesting app" />,
];

function useRequestErrorState() {
  const location = useLocation();
  const message = get(location.state, 'message') as string;
  const title = get(location.state, 'title') as string;

  // HACK -- Cat21: a transaction that may be out is no error, and no fault of the app.
  const isOutcomeUnknown = get(location.state, 'isOutcomeUnknown') === true;
  // HACK -- Cat21: an end the site has no part in (`failedToSign`) asks for no report.
  const isToReport = get(location.state, 'isToReport') !== false;

  return { isOutcomeUnknown, isToReport, message, title };
}

export function RequestError() {
  const { isOutcomeUnknown, isToReport, message, title } = useRequestErrorState();

  if (isOutcomeUnknown) return <GenericError body={message} imageAlt="" title={title} />;

  return (
    <GenericError
      body={message}
      helpTextList={isToReport ? helpTextList : undefined}
      title={title}
    />
  );
}
