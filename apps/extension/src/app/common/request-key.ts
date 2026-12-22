import { requestKeyParam } from '@shared/messaging/answer-on-window-close';

import { initialSearchParams } from './initial-search-params';

/** The key of the request this page was opened for. Nothing is kept under the empty one. */
export function requestKeyOfPage() {
  return initialSearchParams.get(requestKeyParam) ?? '';
}
