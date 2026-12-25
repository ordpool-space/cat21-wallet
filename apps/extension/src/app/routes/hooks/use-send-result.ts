import { useCallback, useMemo } from 'react';
import { useStore } from 'react-redux';
import { useNavigate } from 'react-router';

import { type SendResult, lateState, resultText } from '@shared/cat21/outcome-unknown';

import { useOpenRequest } from '@app/features/psbt-signer/hooks/use-open-request';
import { useToast } from '@app/features/toasts/use-toast';
import type { RootState } from '@app/store';

import { isOtherResultWaiting, shownWallet } from '../page-after-unlock';
import { walletDoorOf } from './use-wallet-door';

/** Reads which wallet, account and network a send is from: at the click that starts it. */
export function useSentFrom() {
  const store = useStore<RootState>();
  return useCallback(() => shownWallet(store.getState()), [store]);
}

/**
 * For a page of the wallet that sends: its result is told also when the page is gone by then.
 * While the password page stands there, the result waits behind it at `address`. That is one
 * page, so the result of a second send is told by a message. So it is in an open wallet, where
 * the person may be about to send something else and no page opens. The message stays until the
 * person closes it.
 */
export function useSendResult() {
  const store = useStore<RootState>();
  const sentFrom = useSentFrom();
  const navigate = useNavigate();
  const { isOpen } = useOpenRequest();
  const { keep, endKept } = useToast();
  return useMemo(
    () => ({
      sentFrom,
      /** Tells the result if the page is gone, and says whether it did. */
      tellLate(address: string, late: SendResult) {
        const { result, txid, of } = late;
        if (isOpen()) {
          // The page says it, so no message says any more that nobody knows it.
          if (txid && result === 'sent') endKept(txid);
          return false;
        }
        const isLocked = walletDoorOf(store.getState()) === 'locked';
        if (isLocked && !isOtherResultWaiting(window.history.state, txid))
          void navigate(address, { replace: true, state: lateState(late) });
        else
          keep({
            message: resultText[result],
            // One that was not sent has no transaction to look for.
            txids: txid && result !== 'failed' ? [txid] : [],
            sentFrom: of,
          });
        return true;
      },
    }),
    [store, sentFrom, navigate, isOpen, keep, endKept]
  );
}
