import { useMemo } from 'react';

import { ensureArray, undefinedIfLengthZero } from '@leather.io/utils';

import { useDefaultRequestParams } from '../hooks/use-default-request-search-params';
import { initialSearchParams } from '../initial-search-params';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. */
export function useRpcSignPsbtParams() {
  const { documentId, origin, tabId } = useDefaultRequestParams();
  const allowedSighash = initialSearchParams.getAll('allowedSighash');
  const broadcast = initialSearchParams.get('broadcast');
  const descriptor = initialSearchParams.get('descriptor');
  const psbtHex = initialSearchParams.get('hex');
  const requestId = initialSearchParams.get('requestId');
  const signAtIndex = initialSearchParams.getAll('signAtIndex');

  return useMemo(
    () => ({
      allowedSighash: undefinedIfLengthZero(ensureArray(allowedSighash).map(h => Number(h))),
      broadcast: broadcast === 'true',
      descriptor: descriptor ?? undefined,
      documentId,
      origin,
      psbtHex,
      requestId,
      signAtIndex: undefinedIfLengthZero(ensureArray(signAtIndex).map(h => Number(h))),
      tabId: tabId ?? 0,
    }),
    [
      allowedSighash,
      broadcast,
      descriptor,
      documentId,
      origin,
      psbtHex,
      requestId,
      signAtIndex,
      tabId,
    ]
  );
}
