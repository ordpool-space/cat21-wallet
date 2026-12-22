import { logger } from '@shared/logger';
import { keepOwnWindowOfRequest, requestKeyParam } from '@shared/messaging/answer-on-window-close';

import { initialSearchParams } from './initial-search-params';

/** The key of the request this page was opened for. Nothing is kept under the empty one. */
export function requestKeyOfPage() {
  return initialSearchParams.get(requestKeyParam) ?? '';
}

/** As the page loads, before it leaves its address, for example to be unlocked. */
export function keepWindowOfPage() {
  const key = requestKeyOfPage();
  if (key === '') return;
  keepOwnWindowOfRequest(key).catch(error =>
    logger.error('The window of the request was not recorded', error)
  );
}
