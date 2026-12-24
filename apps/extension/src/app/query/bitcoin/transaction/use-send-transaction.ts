import { useCallback } from 'react';

import { noteOverPort, sendOverPort } from '@shared/cat21/send-messages';
import type { NoteOptions, SendOrder, TransactionToNote } from '@shared/cat21/send-order';
import { ownWalletId } from '@shared/storage/wallet-of-window';

import { useCurrentAccountId } from '@app/store/accounts/account';
import { accountIdToSliceKey } from '@app/store/agent-policy/agent-policy.hooks';
import { useAppRequestedNetworkId } from '@app/store/networks/networks.hooks';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';
import { unlockIdOf } from '@app/store/unlock-id';

/** The order for a signed transaction, with what this window shows and what it was signed in. */
function useSendOrder() {
  const accountId = accountIdToSliceKey(useCurrentAccountId());
  const { id: networkId } = useCurrentNetwork();
  const isNetworkNamedBySite = useAppRequestedNetworkId() !== undefined;

  return useCallback(
    (rawTx: string, replacedTxid: string | null): SendOrder => ({
      rawTx,
      accountId,
      unlockId: unlockIdOf(rawTx),
      walletId: ownWalletId() ?? null,
      networkId,
      isNetworkNamedBySite,
      replacedTxid,
    }),
    [accountId, isNetworkNamedBySite, networkId]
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
