import { useCallback } from 'react';

import { noteOverPort, sendOverPort } from '@shared/cat21/send-messages';
import type { NoteOptions, SendOrder, TransactionToNote } from '@shared/cat21/send-order';
import { ownWalletId } from '@shared/storage/wallet-of-window';

import { useSignedFor } from '@app/common/made-for';
import { sendNoted } from '@app/common/sends-of-window';
import { signedForIn, unlockIdOf } from '@app/store/unlock-id';

/**
 * The order for a signed transaction, with the account, the network and the unlock it was
 * signed in, whatever the window shows by now. What it did not see signed, as after a
 * reload with a Ledger, is ordered for what it shows.
 */
function useSendOrder() {
  const shown = useSignedFor();

  return useCallback(
    (rawTx: string, replacedTxid: string | null): SendOrder => ({
      ...(signedForIn(rawTx) ?? shown),
      rawTx,
      unlockId: unlockIdOf(rawTx),
      walletId: ownWalletId() ?? null,
      replacedTxid,
    }),
    [shown]
  );
}

interface SendOptions {
  replacedTxid?: string | null;
  knownTries?: string[];
}

/**
 * The one way a window sends a bitcoin transaction: the service worker checks,
 * notes and sends it, and the window notes what became of it (`sendNoted`). `replacedTxid`
 * names the transaction whose coins this one spends again on purpose, `knownTries` for a mint
 * the earlier sends to its recipient the person confirmed.
 */
export function useSendTransaction() {
  const orderOf = useSendOrder();
  return useCallback(
    async (rawTx: string, { replacedTxid = null, knownTries = [] }: SendOptions = {}) => {
      const named = orderOf(rawTx, replacedTxid);
      const order = knownTries.length > 0 ? { ...named, knownTries } : named;
      return await sendNoted(order, () =>
        sendOverPort(info => chrome.runtime.connect(info), order)
      );
    },
    [orderOf]
  );
}

/**
 * Has the coins this wallet signed for noted before a site or a seller gets the
 * transaction, since they may finish and send it by themselves. When this rejects, they
 * must not get it.
 */
export function useNoteTransaction() {
  const orderOf = useSendOrder();
  return useCallback(
    ({ rawTx, outpoints }: TransactionToNote, options: NoteOptions) =>
      noteOverPort(info => chrome.runtime.connect(info), orderOf(rawTx, null), outpoints, options),
    [orderOf]
  );
}
