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

  // HACK -- Cat21: an end the site has no part in (`failedToSign`) asks for no report.
  const isToReport = get(location.state, 'isToReport') !== false;

  return { isToReport, message, title };
}

export function RequestError() {
  const { isToReport, message, title } = useRequestErrorState();

  return (
    <GenericError
      body={message}
      helpTextList={isToReport ? helpTextList : undefined}
      title={title}
    />
  );
}
