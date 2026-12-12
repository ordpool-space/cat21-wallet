import { useMemo } from 'react';

import { SignedMessageType } from '@shared/signature/signature-types';

import { useDefaultRequestParams } from '@app/common/hooks/use-default-request-search-params';
import { initialSearchParams } from '@app/common/initial-search-params';
import { getGenericSignaturePayloadFromToken } from '@app/common/signature/requests';
import { useStacksAccounts } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. */
export function useSignatureRequestSearchParams() {
  const { documentId, origin, tabId } = useDefaultRequestParams();

  return useMemo(() => {
    const requestToken = initialSearchParams.get('request');
    const messageType = initialSearchParams.get('messageType') as SignedMessageType;

    return {
      documentId,
      tabId,
      requestToken,
      origin,
      messageType,
    };
  }, [documentId, origin, tabId]);
}

function useSignatureRequestState() {
  const { requestToken } = useSignatureRequestSearchParams();
  return useMemo(() => {
    if (!requestToken) return null;
    return getGenericSignaturePayloadFromToken(requestToken);
  }, [requestToken]);
}

export function useSignatureRequestAccountIndex() {
  const signaturePayload = useSignatureRequestState();
  const accounts = useStacksAccounts();

  if (!signaturePayload?.stxAddress) return;
  const { stxAddress } = signaturePayload;

  if (stxAddress && accounts) {
    const account = accounts.find(account => account.address === stxAddress);
    if (account) {
      return account.accountIndex;
    }
  }
  return undefined;
}
