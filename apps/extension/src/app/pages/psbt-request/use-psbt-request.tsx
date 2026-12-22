import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';

import { isError } from '@leather.io/utils';

import { finalizePsbt } from '@shared/actions/finalize-psbt';
import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

import type { SignPsbtArgs } from '@app/common/psbt/requests';
import { usePsbtRequestSearchParams } from '@app/common/psbt/use-psbt-request-params';
import { usePsbtSigner } from '@app/features/psbt-signer/hooks/use-psbt-signer';
import { signingRequestOf } from '@app/features/psbt-signer/psbt-signing-plan';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. */
export function usePsbtRequest() {
  const [isLoading, setIsLoading] = useState(false);

  const navigate = useNavigate();
  const { appName, documentId, origin, payload, requestToken, signAtIndex, tabId } =
    usePsbtRequestSearchParams();
  const { signPsbt, getRawPsbt, getPsbtAsTransaction } = usePsbtSigner();

  return useMemo(() => {
    return {
      appName,
      indexesToSign: signAtIndex,
      isLoading,
      getRawPsbt,
      origin,
      psbtHex: payload.hex,
      onDenyPsbtSigning() {
        analytics.track('request_psbt_cancel');
        finalizePsbt({
          data: 'PSBT request was canceled',
          documentId,
          requestPayload: requestToken,
          tabId,
        });
      },
      // HACK -- Cat21: takes the coins the dialog named. Upstream:
      // async onSignPsbt() {
      async onSignPsbt({ approvedCoins = [] }: SignPsbtArgs) {
        setIsLoading(true);
        analytics.track('request_sign_psbt_submit');

        const tx = getPsbtAsTransaction(payload.hex);

        try {
          // HACK -- Cat21: the signer works out the inputs to sign. Upstream:
          // const signingConfig = getDefaultSigningConfig(hexToBytes(payload.hex), signAtIndex);
          // const signedTx = await signPsbt({ tx, signingConfig });
          const signedTx = await signPsbt({
            tx,
            approvedCoins,
            request: signingRequestOf(signAtIndex),
          });

          const signedPsbt = signedTx.toPSBT();

          setIsLoading(false);

          finalizePsbt({
            data: { hex: bytesToHex(signedPsbt) },
            documentId,
            requestPayload: requestToken,
            tabId,
          });
        } catch (e) {
          return navigate(RouteUrls.RequestError, {
            state: { message: isError(e) ? e.message : '', title: 'Failed to sign' },
          });
        }
      },
    };
  }, [
    appName,
    signAtIndex,
    isLoading,
    getRawPsbt,
    documentId,
    origin,
    payload.hex,
    requestToken,
    tabId,
    getPsbtAsTransaction,
    signPsbt,
    navigate,
  ]);
}
