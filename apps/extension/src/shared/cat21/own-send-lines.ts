import { isTxid } from './spent-outpoints';

/**
 * What a window is told of a transaction this wallet sent whose outcome is not known, for
 * the account and the network it shows. Its time is that of the last try.
 */
export type OwnSendLine =
  /** The request is under way. */
  | { state: 'sending'; txid: string; at: number }
  | {
      state: 'unclear';
      txid: string;
      at: number;
      /** The signed transaction is still there for the same unlock. */
      canSendAgain: boolean;
      /** When its coins may be free again; null when the network could not be asked. */
      minutes: number | null;
      /** It pays a higher fee for a transaction the network knows and has in no block. */
      isFirstWaiting: boolean;
    }
  /** The network said twice that it does not know it, and its coins are free. */
  | { state: 'freed'; txid: string; at: number };

/** What the wallet knows of its sends that paid one script. */
export interface TriesToScript {
  /** Which may have been sent, newest first. */
  open: string[];
  /** Which are decided: sent, or can never go through any more. */
  ended: { txid: string; became: 'sent' | 'never' }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isOwnSendLine(value: unknown): value is OwnSendLine {
  if (!isRecord(value) || !isTxid(value.txid) || !Number.isSafeInteger(value.at)) return false;
  if (value.state === 'sending' || value.state === 'freed') return true;
  return (
    value.state === 'unclear' &&
    typeof value.canSendAgain === 'boolean' &&
    (value.minutes === null || Number.isSafeInteger(value.minutes)) &&
    typeof value.isFirstWaiting === 'boolean'
  );
}

export function isTriesToScript(value: unknown): value is TriesToScript {
  return (
    isRecord(value) &&
    Array.isArray(value.open) &&
    value.open.every(isTxid) &&
    Array.isArray(value.ended) &&
    value.ended.every(
      one => isRecord(one) && isTxid(one.txid) && (one.became === 'sent' || one.became === 'never')
    )
  );
}
