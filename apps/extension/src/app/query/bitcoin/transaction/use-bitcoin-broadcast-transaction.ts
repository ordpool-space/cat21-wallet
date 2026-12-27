import { useCallback, useState } from 'react';

import { decodeBitcoinTx } from '@leather.io/bitcoin';
import { delay } from '@leather.io/utils';

import { useCheckTaprootUtxos } from './use-check-taproot-utxos';
import { useSendTransaction } from './use-send-transaction';

interface BroadcastCallbackArgs {
  tx: string;
  skipTaprootWarning?: boolean;
  delayTime?: number;
  /** HACK -- Cat21: the transaction whose coins it spends again on purpose. */
  replacedTxid?: string;
  /** HACK -- Cat21: runs right before the transaction is sent; when it fails, nothing is sent. */
  onBeforeSending?(): Promise<void>;
  onSuccess?(txid: string): void;
  onError?(error: Error): void;
  onFinally?(): void;
}

type CheckInputs = ReturnType<typeof useCheckTaprootUtxos>['checkIfInputsIncludeTaproot'];

export function useBitcoinBroadcastTransaction() {
  const { checkIfInputsIncludeTaproot } = useCheckTaprootUtxos();
  return useBroadcast(checkIfInputsIncludeTaproot);
}

/**
 * HACK -- Cat21: sends without a look at the taproot coins, which would read every coin of
 * the account, by its addresses. It is for a request that has named what its inputs carry.
 */
export function useBroadcastWithoutCoinRead() {
  return useBroadcast(null);
}

/* HACK -- Cat21: the check comes from the two hooks above. Upstream is one hook, which has it
   from `useCheckTaprootUtxos` itself. */
function useBroadcast(checkIfInputsIncludeTaproot: CheckInputs | null) {
  /* HACK -- Cat21: the service worker sends. Upstream:
  const client = useBitcoinClient();
  */
  const sendTransaction = useSendTransaction();
  const [isBroadcasting, setIsBroadcasting] = useState(false);

  const broadcastTx = useCallback(
    async ({
      tx,
      skipTaprootWarning = false,
      onBeforeSending,
      onSuccess,
      onError,
      onFinally,
      delayTime = 700,
      replacedTxid,
    }: BroadcastCallbackArgs) => {
      try {
        if (!skipTaprootWarning && checkIfInputsIncludeTaproot) {
          const inputs = decodeBitcoinTx(tx).inputs;
          const shouldHalt = await checkIfInputsIncludeTaproot(inputs);
          if (shouldHalt) return;
        }

        setIsBroadcasting(true);
        // HACK -- Cat21: awaited, so that what it records is there before the request leaves.
        await onBeforeSending?.();
        /* HACK -- Cat21: the service worker sends (`sendOverPort`) and tells the answer:
           a refusal of the wallet as SendRefusedError (nothing sent),
           a txid only from a 2xx with a txid, a busy API as
           BroadcastNotSentError (nothing sent, when to try again), a refusal
           (4xx) as an error naming status and body, a failed request or any
           other answer as BroadcastOutcomeUnknownError (it may have been sent).
           Upstream:
        const resp = await client.transactionsApi.broadcastTransaction(tx);
        // simulate slower broadcast time to allow mempool refresh
        await delay(delayTime);
        if (!resp.ok) throw new Error(await resp.text());
        const txid = await resp.text();
        */
        const txid = await sendTransaction(tx, { replacedTxid });
        // simulate slower broadcast time to allow mempool refresh
        await delay(delayTime);
        onSuccess?.(txid);
        return txid;
      } catch (e) {
        onError?.(e as Error);
        return;
      } finally {
        setIsBroadcasting(false);
        onFinally?.();
      }
    },
    [checkIfInputsIncludeTaproot, sendTransaction]
  );

  return { broadcastTx, isBroadcasting };
}
