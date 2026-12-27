import { BroadcastNotSentError, type TxFailureCode, describeTxFailure } from 'ordpool-sdk/core';

import type { SpendOutcome } from './spent-outpoints';

/** What became of a broadcast; `refused` means that the node surely did not take it. */
export type BroadcastOutcome = SpendOutcome | 'refused';

/**
 * What each reason of a node's answer says about the coins. `refused` stands
 * only where the node checked this transaction and turned it down for itself.
 * A missing or spent input, a conflict and a replacement that pays too little
 * name another spend of the coin, so the coin stays out. A replacement that pays too
 * little is `outbid`: this transaction was surely not taken, its coins are still
 * spent by the other one. A reason ordpool-sdk adds is a compile error here until it
 * is given its place.
 */
const MEANING_OF_REASON: Record<TxFailureCode, BroadcastOutcome | 'outbid'> = {
  'fee-below-relay-minimum': 'refused',
  'unconfirmed-chain-too-long': 'refused',
  'fee-above-node-maximum': 'refused',
  'not-standard': 'refused',
  'not-accepted-yet': 'refused',
  'signature-or-script-refused': 'refused',
  'already-sent': 'sent',
  'replacement-fee-too-low': 'outbid',
  'inputs-missing-or-spent': 'unclear',
  'wallet-declined': 'unclear',
  'network-unreachable': 'unclear',
  'broadcast-busy': 'unclear',
  'broadcast-outcome-unknown': 'unclear',
  unknown: 'unclear',
  'coins-unavailable': 'unclear',
  'preview-failed': 'unclear',
  'bid-unreadable': 'unclear',
  'preview-stale': 'unclear',
  'cat-utxo-refused': 'unclear',
  // Said before anything is signed or sent, or about a wallet other than this
  // one: none of them is a node's answer.
  'mint-coin-spent': 'unclear',
  'transfer-coin-spent': 'unclear',
  'accept-coin-spent': 'unclear',
  'wallet-left': 'unclear',
  'wallet-left-unpublished': 'unclear',
  'wallet-not-connected': 'unclear',
  'wallet-changed-transaction': 'unclear',
  'wallet-changed-transaction-unpublished': 'unclear',
  'wallet-signed-partly': 'unclear',
  'wallet-signed-partly-unpublished': 'unclear',
  'signed-psbt-unreadable': 'unclear',
  'signed-psbt-unsigned': 'unclear',
  'signed-psbt-different': 'unclear',
  'signed-psbt-invalid': 'unclear',
  'coin-details-differ': 'unclear',
  'bid-value-differs': 'unclear',
  'outpoint-spent': 'unclear',
};

/** The node's refusal as ordpool-sdk's `broadcastVia` words it: electrs answers each with 400. */
const NODE_ANSWER = /^broadcast HTTP 400: /u;

function meaningOf(err: unknown): BroadcastOutcome | 'outbid' {
  if (err instanceof BroadcastNotSentError) return 'refused';
  if (!(err instanceof Error) || !NODE_ANSWER.test(err.message)) return 'unclear';
  const { code } = describeTxFailure(err.message);
  return Object.hasOwn(MEANING_OF_REASON, code) ? MEANING_OF_REASON[code] : 'unclear';
}

/**
 * What a failed broadcast says about its coins. Only the busy API, which
 * forwards nothing, and a reason that stands on the list above are a refusal;
 * every other error leaves it open.
 */
export function outcomeOfFailure(err: unknown): BroadcastOutcome {
  const meaning = meaningOf(err);
  return meaning === 'outbid' ? 'unclear' : meaning;
}

/**
 * Whether a failed broadcast surely did not take this transaction, by the same list: only
 * then may somebody be told so, who might pay with another coin next.
 */
export function isTurnedDown(err: unknown): boolean {
  const meaning = meaningOf(err);
  return meaning === 'refused' || meaning === 'outbid';
}
