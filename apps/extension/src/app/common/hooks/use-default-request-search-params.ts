import { useMemo } from 'react';

import { isString } from '@leather.io/utils';

import { initialSearchParams } from '@app/common/initial-search-params';

/* HACK -- Cat21: carries the requesting frame's frameId (upstream 2fd3af365) so the answer
 * reaches only that frame, not every frame of the tab. */
export function useDefaultRequestParams() {
  return useMemo(() => {
    const origin = initialSearchParams.get('origin');
    const tabId = initialSearchParams.get('tabId');
    const frameId = initialSearchParams.get('frameId');
    const flow = initialSearchParams.get('flow');

    return {
      origin,
      flow,
      frameId: isString(frameId) ? parseInt(frameId, 10) : (frameId ?? 0),
      tabId: isString(tabId) ? parseInt(tabId, 10) : (tabId ?? 0),
    };
  }, []);
}
