import { useCallback, useState } from 'react';

import { broadcastVia } from 'ordpool-sdk/core';

import { decodeBitcoinTx } from '@leather.io/bitcoin';
import { delay } from '@leather.io/utils';

// HACK -- Cat21: what tells the agent which coins a broadcast spent.
import { tellingSpends } from '@shared/cat21/after-broadcast';

import { tellCoinsSpent } from '@app/common/tell-coins-spent';

import { useBitcoinClient } from '../clients/bitcoin-client';
import { useCheckTaprootUtxos } from './use-check-taproot-utxos';

interface BroadcastCallbackArgs {
  tx: string;
  skipTaprootWarning?: boolean;
  delayTime?: number;
  onSuccess?(txid: string): void;
  onError?(error: Error): void;
  onFinally?(): void;
}
export function useBitcoinBroadcastTransaction() {
  const client = useBitcoinClient();
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const { checkIfInputsIncludeTaproot } = useCheckTaprootUtxos();

  const broadcastTx = useCallback(
    async ({
      tx,
      skipTaprootWarning = false,
      onSuccess,
      onError,
      onFinally,
      delayTime = 700,
    }: BroadcastCallbackArgs) => {
      try {
        if (!skipTaprootWarning) {
          const inputs = decodeBitcoinTx(tx).inputs;
          const shouldHalt = await checkIfInputsIncludeTaproot(inputs);
          if (shouldHalt) return;
        }

        setIsBroadcasting(true);
        /* HACK -- Cat21: ordpool-sdk's broadcastVia sends and reads the answer:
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
        /* HACK -- Cat21: the agent reads the same coins in the service worker,
           which keeps the ones this spent from it once it went out or may have. */
        const txid = await tellingSpends(
          broadcastVia(raw => client.transactionsApi.broadcastTransaction(raw)),
          tellCoinsSpent
        )(tx);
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
    [checkIfInputsIncludeTaproot, client]
  );

  return { broadcastTx, isBroadcasting };
}
