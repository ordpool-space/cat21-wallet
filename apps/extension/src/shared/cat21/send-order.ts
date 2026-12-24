import type { SendRefusal } from './send-refusals';

/** A finished transaction to send, and what it was signed for. */
export interface SendOrder {
  rawTx: string;
  /** `<fingerprint>:<accountIndex>` */
  accountId: string;
  /**
   * The id of the unlock the signing keys come from (`UNLOCK_ID_KEY`); null without
   * one. Only wallets on a Ledger alone need none.
   */
  unlockId: string | null;
  /** The id of the stored wallet it was signed for (`wallet-of-window.ts`); null when not known. */
  walletId: string | null;
  /** The network the person was shown, or the agent's call began on. */
  networkId: string;
  /** Whether a site's request named that network, whatever the wallet is set to. */
  isNetworkNamedBySite: boolean;
  /** The transaction it replaces on purpose, whose coins it may spend again; null for none. */
  replacedTxid: string | null;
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
  /** It may have been sent. */
  | { result: 'unknown'; detail: string };
