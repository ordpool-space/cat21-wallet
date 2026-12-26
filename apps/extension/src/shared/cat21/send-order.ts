import type { SendRefusal } from './send-refusals';
import type { SignedFor } from './signed-for';

/** A finished transaction to send, and what it was signed for. */
export interface SendOrder extends SignedFor {
  rawTx: string;
  /**
   * The id of the unlock the signing keys come from (`UNLOCK_ID_KEY`); null without
   * one. Only wallets on a Ledger alone need none.
   */
  unlockId: string | null;
  /** The name of the stored wallet it was signed for (`wallet-of-window.ts`); null when not known. */
  walletId: string | null;
  /** The transaction it replaces on purpose, whose coins it may spend again; null for none. */
  replacedTxid: string | null;
  /** For a mint: the earlier sends to its recipient the window named and the person confirmed. */
  knownTries?: string[];
}

/** A signed transaction somebody else may finish and send. */
export interface TransactionToNote {
  /** Without the signatures it still lacks: another party's can change its id. */
  rawTx: string;
  /** Its coins this wallet signed for, `<txid>:<vout>`. */
  outpoints: string[];
}

export interface NoteOptions {
  /**
   * Whether it may share a coin with another transaction that may be out. Only for a site's
   * request, whose dialog names that coin; the wallet's own bids pay with another one.
   */
  mayShareUnclear: boolean;
}

/** What became of an order. An error does not survive a message, so each is told as data. */
export type SendAnswer =
  | { result: 'sent'; txid: string }
  /** The wallet did not send it. */
  | { result: 'refused'; reason: SendRefusal }
  /** The bitcoin API was busy and did not take it. */
  | { result: 'busy'; retryAfterSeconds: number | null }
  /** The bitcoin API turned it down, in its words. */
  | { result: 'turned-down'; message: string }
  /**
   * It may have been sent. `turnedDown`: by an earlier try only, since the bitcoin API turned
   * this one down, in its words; null when nobody knows about this one either.
   */
  | { result: 'unknown'; detail: string; turnedDown: string | null };
