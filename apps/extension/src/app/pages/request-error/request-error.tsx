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

  return { message, title, isOutcomeUnknown };
}

export function RequestError() {
  const { message, title, isOutcomeUnknown } = useRequestErrorState();

  if (isOutcomeUnknown) return <GenericError body={message} imageAlt="" title={title} />;

  return <GenericError body={message} helpTextList={helpTextList} title={title} />;
}
