import { useMemo } from 'react';

import { isString } from '@leather.io/utils';

import { initialSearchParams } from '@app/common/initial-search-params';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. A url without
 * the param yields an empty documentId, which `sendMessageToOriginatingFrame` never sends: the
 * answer reaches no frame instead of some other one. */
export function useDefaultRequestParams() {
  return useMemo(() => {
    const origin = initialSearchParams.get('origin');
    const tabId = initialSearchParams.get('tabId');
    const documentId = initialSearchParams.get('documentId');
    const flow = initialSearchParams.get('flow');

    return {
      origin,
      flow,
      documentId: documentId ?? '',
      tabId: isString(tabId) ? parseInt(tabId, 10) : (tabId ?? 0),
    };
  }, []);
}
