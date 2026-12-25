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

/** The signed transactions of the review pages whose button was pressed. */
const underWay = new Set<string>();

export async function whileUnderWay(tx: string, send: () => Promise<unknown>) {
  underWay.add(tx);
  try {
    await send();
  } finally {
    underWay.delete(tx);
  }
}
export function isUnderWay(tx: string) {
  return underWay.has(tx);
}
