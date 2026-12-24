import { useCallback } from 'react';

import { noteOverPort, sendOverPort } from '@shared/cat21/send-messages';
import type { NoteOptions, SendOrder, TransactionToNote } from '@shared/cat21/send-order';
import { ownWalletId } from '@shared/storage/wallet-of-window';

import { useSignedFor } from '@app/common/made-for';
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

/**
 * The one way a window sends a bitcoin transaction: the service worker checks,
 * notes and sends it. `replacedTxid` names the transaction whose coins this one
 * spends again on purpose.
 */
export function useSendTransaction() {
  const orderOf = useSendOrder();
  return useCallback(
    (rawTx: string, { replacedTxid = null }: { replacedTxid?: string | null } = {}) =>
      sendOverPort(info => chrome.runtime.connect(info), orderOf(rawTx, replacedTxid)),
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
