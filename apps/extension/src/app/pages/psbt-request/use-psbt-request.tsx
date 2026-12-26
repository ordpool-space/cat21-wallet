import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';

/* HACK -- Cat21: `noSignatureState` reads the error. Upstream:
import { isError } from '@leather.io/utils'; */
import { finalizePsbt } from '@shared/actions/finalize-psbt';
import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';
import { analytics } from '@shared/utils/analytics';

import { assertSignedForOwnWallet } from '@app/common/assert-signing-own-wallet';
import { useSignedFor } from '@app/common/made-for';
import type { SignPsbtArgs } from '@app/common/psbt/requests';
import { usePsbtRequestSearchParams } from '@app/common/psbt/use-psbt-request-params';
import { nothingSpent } from '@app/features/psbt-signer/coin-standing';
import { useOpenRequest } from '@app/features/psbt-signer/hooks/use-open-request';
import { useOwnPublicKeys } from '@app/features/psbt-signer/hooks/use-own-public-keys';
import { usePsbtSigner } from '@app/features/psbt-signer/hooks/use-psbt-signer';
import { signingRequestOf } from '@app/features/psbt-signer/psbt-signing-plan';
import { RequestClosedError } from '@app/features/psbt-signer/request-closed-error';
import { noSignatureState } from '@app/features/psbt-signer/signature-not-given';
import { nothingShown } from '@app/features/psbt-signer/signed-as-shown';
import { transactionToNote } from '@app/features/psbt-signer/transaction-to-note';
import { useNoteTransaction } from '@app/query/bitcoin/transaction/use-send-transaction';
import { unlockOfWindow } from '@app/store/unlock-id';

/* HACK -- Cat21: carries the requesting document's documentId (upstream 2fd3af365 carries the
 * frameId) so the answer reaches only that document, not every frame of the tab. */
export function usePsbtRequest() {
  const [isLoading, setIsLoading] = useState(false);

  const navigate = useNavigate();
  const { appName, documentId, origin, payload, requestToken, signAtIndex, tabId } =
    usePsbtRequestSearchParams();
  const { signPsbt, getRawPsbt, getPsbtAsTransaction } = usePsbtSigner();
  // HACK -- Cat21: a request closed while the coins are read signs nothing.
  const { isOpen, close } = useOpenRequest();
  const noteTransaction = useNoteTransaction();
  const { segwit, taproot } = useOwnPublicKeys();
  const signedFor = useSignedFor();

  return useMemo(() => {
    return {
      appName,
      indexesToSign: signAtIndex,
      isLoading,
      getRawPsbt,
      origin,
      psbtHex: payload.hex,
      onDenyPsbtSigning() {
        // HACK -- Cat21: the site has its one refusal, and nothing is signed any more.
        if (!isOpen()) return closeWindow();
        close();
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
      async onSignPsbt({
        approvedCoins = [],
        shown = nothingShown,
        standing = nothingSpent,
        wait,
      }: SignPsbtArgs) {
        // HACK -- Cat21: the dialog stays, with its Cancel, while a fee that could not be
        // checked is read again. Upstream: setIsLoading(true);
        if (!wait) setIsLoading(true);
        analytics.track('request_sign_psbt_submit');

        const tx = getPsbtAsTransaction(payload.hex);
        let hasSignature = false;
        // HACK -- Cat21: a signature made in it goes to the site only while it lasts.
        const unlock = unlockOfWindow();

        try {
          // HACK -- Cat21: the signer works out the inputs to sign. Upstream:
          // const signingConfig = getDefaultSigningConfig(hexToBytes(payload.hex), signAtIndex);
          // const signedTx = await signPsbt({ tx, signingConfig });
          const signedTx = await signPsbt({
            tx,
            approval: {
              coins: approvedCoins,
              shown,
              standing,
              isOpen,
              wait: wait && {
                signal: wait.signal,
                over() {
                  wait.over();
                  setIsLoading(true);
                },
              },
            },
            request: signingRequestOf(signAtIndex),
          });
          hasSignature = true;

          // HACK -- Cat21: others may finish and send it, so its coins are noted first.
          const toNote = transactionToNote(signedTx, { segwit, taproot });
          if (toNote) await noteTransaction(toNote, { mayShareUnclear: true });
          await assertSignedForOwnWallet(signedFor, unlock);
          const signedPsbt = signedTx.toPSBT();

          // HACK -- Cat21: the spinner stays until the window closes, so a request that
          // is answered shows no second Confirm. Upstream:
          // setIsLoading(false);

          // HACK -- Cat21: a page that closed while the coins were noted answers nothing. Else the
          // signature is the one answer, also before the next render.
          if (!isOpen()) return;
          close();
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
            // HACK -- Cat21: no way back to a second Confirm, and a dropped signature and a fee
            // that is known by now are told as such. Upstream:
            // state: { message: isError(e) ? e.message : '', title: 'Failed to sign' },
            replace: true,
            state: noSignatureState(e, { hasSignature }),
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
    close,
    navigate,
    noteTransaction,
    segwit,
    signedFor,
    taproot,
  ]);
}
