import { decodeToken } from 'jsontokens';

import type { CommonSignaturePayload } from '@shared/utils/legacy-requests';

export function getGenericSignaturePayloadFromToken(requestToken: string): CommonSignaturePayload {
  const token = decodeToken(requestToken);
  return token.payload as unknown as CommonSignaturePayload;
}
