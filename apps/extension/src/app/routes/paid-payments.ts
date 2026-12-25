import { useCallback, useEffect, useState } from 'react';

/**
 * Between the send of a payment and the page that is open when its result comes. All of it is in
 * the memory of the window alone.
 */
export interface Payment {
  recipient: string;
  amount: string | number;
  isSendingMax: boolean;
}
export interface PaidPayment extends Payment {
  /** The wallet, account and network it was sent from (`shownWallet`). */
  of: string;
}

type Listener = (paid: PaidPayment) => void;
const listeners = new Set<Listener>();

/** Tells of a payment that was sent, or may have been, once the page of its send is gone. */
export function tellPaid(paid: PaidPayment) {
  listeners.forEach(listener => listener(paid));
}
export function listenToPaid(listener: Listener) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The open review pages whose button was pressed, each with its signed transaction. */
const underWay = new Map<symbol, string>();

/**
 * For the review page: marks it while it sends `tx`. The mark ends with the page. Back and Forward
 * open the same entry of the history again, with the same `location.key` and the same transaction,
 * and nobody has pressed anything on that page.
 */
export function useWhileUnderWay(tx: string) {
  const [page] = useState(() => Symbol('review page'));
  useEffect(() => () => void underWay.delete(page), [page]);
  return useCallback(
    async (send: () => Promise<unknown>) => {
      underWay.set(page, tx);
      try {
        await send();
      } finally {
        underWay.delete(page);
      }
    },
    [page, tx]
  );
}
export function isUnderWay(tx: string) {
  return [...underWay.values()].includes(tx);
}
