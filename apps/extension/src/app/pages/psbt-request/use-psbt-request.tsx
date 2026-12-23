import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';

import { finalizePsbt } from '@shared/actions/finalize-psbt';
import { signingFailure } from '@shared/cat21/send-refusals';
import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

import type { SignPsbtArgs } from '@app/common/psbt/requests';
import { usePsbtRequestSearchParams } from '@app/common/psbt/use-psbt-request-params';
import { finishedTransactionOf } from '@app/features/psbt-signer/finished-transaction';
import { useOpenRequest } from '@app/features/psbt-signer/hooks/use-open-request';
import { usePsbtSigner } from '@app/features/psbt-signer/hooks/use-psbt-signer';
import { signingRequestOf } from '@app/features/psbt-signer/psbt-signing-plan';
import { RequestClosedError } from '@app/features/psbt-signer/request-closed-error';
import { nothingShown } from '@app/features/psbt-signer/signed-as-shown';
import { useNoteTransaction } from '@app/query/bitcoin/transaction/use-send-transaction';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. */
export function usePsbtRequest() {
  const [isLoading, setIsLoading] = useState(false);

  const navigate = useNavigate();
  const { appName, documentId, origin, payload, requestToken, signAtIndex, tabId } =
    usePsbtRequestSearchParams();
  const { signPsbt, getRawPsbt, getPsbtAsTransaction } = usePsbtSigner();
  // HACK -- Cat21: a request closed while the coins are read signs nothing.
  const { isOpen } = useOpenRequest();
  const noteTransaction = useNoteTransaction();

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
      async onSignPsbt({ approvedCoins = [], shown = nothingShown }: SignPsbtArgs) {
        setIsLoading(true);
        analytics.track('request_sign_psbt_submit');

        const tx = getPsbtAsTransaction(payload.hex);

        try {
          // HACK -- Cat21: the signer works out the inputs to sign. Upstream:
          // const signingConfig = getDefaultSigningConfig(hexToBytes(payload.hex), signAtIndex);
          // const signedTx = await signPsbt({ tx, signingConfig });
          const signedTx = await signPsbt({
            tx,
            approval: { coins: approvedCoins, shown, isOpen },
            request: signingRequestOf(signAtIndex),
          });

          // HACK -- Cat21: the site may send it itself, so its coins are noted first.
          const finished = finishedTransactionOf(signedTx);
          if (finished) await noteTransaction(finished);
          const signedPsbt = signedTx.toPSBT();

          // HACK -- Cat21: the spinner stays until the window closes, so a request that
          // is answered shows no second Confirm. Upstream:
          // setIsLoading(false);

          finalizePsbt({
            data: { hex: bytesToHex(signedPsbt) },
            documentId,
            requestPayload: requestToken,
            tabId,
          });
        } catch (e) {
          // HACK -- Cat21: nobody waits for the answer of a closed request.
          if (e instanceof RequestClosedError) return;
          return navigate(RouteUrls.RequestError, {
            // HACK -- Cat21: Upstream: message: isError(e) ? e.message : ''
            state: { message: signingFailure(e), title: 'Failed to sign' },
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
    isOpen,
    navigate,
    noteTransaction,
  ]);
}
