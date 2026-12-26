import { requestKeyParam } from '@shared/messaging/answer-on-window-close';

import { initialSearchParams } from './initial-search-params';
import { otherOwnerInRequestText, otherOwnerText } from './nothing-signed';

/** Whether this window was opened for one request, of a site or of an agent. */
export function isRequestWindow() {
  return [requestKeyParam, 'cat21RequestId', 'tabId'].some(name => initialSearchParams.has(name));
}

/** Whether a site waits for what this window signs. */
export function isWindowOfSite() {
  return initialSearchParams.has('tabId');
}

/** What a person reads in this window when nothing was signed because of another account or network. */
export function otherOwnerTextHere() {
  return isRequestWindow() ? otherOwnerInRequestText : otherOwnerText;
}
