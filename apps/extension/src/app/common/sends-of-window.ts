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
/** By txid: how often this window sent it, without the tries that surely did not leave. */
const tries = new Map<string, number>();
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
function isOver(
  other: SendOfWindow,
  { txid, replacedTxid }: Pick<SendOfWindow, 'txid' | 'replacedTxid'>
) {
  if (other.txid === txid) return true;
  return (
    replacedTxid !== null && (other.txid === replacedTxid || other.replacedTxid === replacedTxid)
  );
}

/**
 * Sends a transaction through `send` with its note, which is there before anything leaves.
 * What one try of the same transaction leaves open, another one that was not sent does not
 * settle, whichever began or ended first.
 */
export async function sendNoted(
  { rawTx, replacedTxid }: { rawTx: string; replacedTxid: string | null },
  send: () => Promise<string>
): Promise<string> {
  const { txid } = spendOf(rawTx);
  tries.set(txid, (tries.get(txid) ?? 0) + 1);
  if (!sends.some(one => one.txid === txid)) {
    keep([...sends, { txid, replacedTxid, outcome: 'unclear' }]);
  }
  try {
    const sentTxid = await send();
    for (const one of sends) {
      if (one.txid !== txid && isOver(one, { txid, replacedTxid })) tries.delete(one.txid);
    }
    keep([
      ...sends.filter(one => !isOver(one, { txid, replacedTxid })),
      { txid, replacedTxid, outcome: 'sent' },
    ]);
    return sentTxid;
  } catch (error) {
    if (isSurelyNotSent(error)) {
      const left = (tries.get(txid) ?? 0) - 1;
      if (left > 0) {
        tries.set(txid, left);
      } else {
        tries.delete(txid);
        keep(sends.filter(one => one.txid !== txid));
      }
    }
    throw error;
  }
}
