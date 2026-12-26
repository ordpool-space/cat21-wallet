import { useCallback } from 'react';

import { finalizeAuthResponse } from '@shared/actions/finalize-auth-response';

import { useOnboardingState } from '../hooks/auth/use-onboarding-state';
import { useDefaultRequestParams } from '../hooks/use-default-request-search-params';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. */
export function useCancelAuthRequest() {
  const { decodedAuthRequest, authRequest } = useOnboardingState();
  const { documentId, origin, tabId } = useDefaultRequestParams();

  return useCallback(() => {
    if (!decodedAuthRequest || !authRequest || !origin || !tabId) {
      return;
    }
    const authResponse = 'cancel';
    finalizeAuthResponse({
      decodedAuthRequest,
      documentId,
      authRequest,
      authResponse,
      requestingOrigin: origin,
      tabId,
    });
  }, [decodedAuthRequest, authRequest, documentId, origin, tabId]);
}
