import { isTurnedDown } from '@shared/cat21/after-broadcast';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import { spendOf } from '@shared/cat21/spent-outpoints';

export interface SendOfWindow {
  txid: string;
  /** The transaction whose coins it spends again on purpose. */
  replacedTxid: string | null;
  /** Unclear from before it leaves the window until a sure answer. */
  outcome: 'unclear' | 'sent';
}

/**
 * The bitcoin transactions this window sent or may have sent, for the notice of a window
 * whose wallet is not the stored one: the page that would tell the outcome is not shown
 * there. One that was surely not sent is not among them.
 */
let sends: readonly SendOfWindow[] = [];
const listeners = new Set<() => void>();

function keep(next: readonly SendOfWindow[]) {
  sends = next;
  for (const listener of [...listeners]) listener();
}

export function sendsOfWindow() {
  return sends;
}

export function subscribeToSends(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Resolves once every transaction of this window has a sure answer, which may be never. */
export function untilNoSendIsUnclear(): Promise<void> {
  return new Promise(resolve => {
    function look() {
      if (sends.some(({ outcome }) => outcome === 'unclear')) return;
      listeners.delete(look);
      resolve();
    }
    listeners.add(look);
    look();
  });
}

/** Only these say that nothing left; any other error leaves it open. */
function isSurelyNotSent(error: unknown) {
  return error instanceof SendRefusedError || isTurnedDown(error);
}

/** Once one of the transactions that spend the same coins is out, the others cannot be. */
function isOver(other: SendOfWindow, { txid, replacedTxid }: Omit<SendOfWindow, 'outcome'>) {
  if (other.txid === txid) return true;
  return (
    replacedTxid !== null && (other.txid === replacedTxid || other.replacedTxid === replacedTxid)
  );
}

/**
 * Sends a transaction through `send` with its note, which is there before anything leaves.
 * What an earlier try of the same transaction left open, a later one that was not sent does
 * not settle.
 */
export async function sendNoted(
  { rawTx, replacedTxid }: { rawTx: string; replacedTxid: string | null },
  send: () => Promise<string>
): Promise<string> {
  const { txid } = spendOf(rawTx);
  const isFirstTry = !sends.some(one => one.txid === txid);
  if (isFirstTry) keep([...sends, { txid, replacedTxid, outcome: 'unclear' }]);
  try {
    const sentTxid = await send();
    keep([
      ...sends.filter(one => !isOver(one, { txid, replacedTxid })),
      { txid, replacedTxid, outcome: 'sent' },
    ]);
    return sentTxid;
  } catch (error) {
    if (isFirstTry && isSurelyNotSent(error)) keep(sends.filter(one => one.txid !== txid));
    throw error;
  }
}
