import { BroadcastNotSentError, type TxFailureCode, describeTxFailure } from 'ordpool-sdk/core';

import type { SpendOutcome } from './spent-outpoints';

/** What became of a broadcast; `refused` means that the node surely did not take it. */
export type BroadcastOutcome = SpendOutcome | 'refused';

/**
 * What each reason of a node's answer says about the coins. `refused` stands
 * only where the node checked this transaction and turned it down for itself.
 * A missing or spent input, a conflict and a replacement that pays too little
 * name another spend of the coin, so they are `unclear`: the coin stays out. A
 * reason ordpool-sdk adds is a compile error here until it is given its place.
 */
const OUTCOME_OF_REASON: Record<TxFailureCode, BroadcastOutcome> = {
  'fee-below-relay-minimum': 'refused',
  'unconfirmed-chain-too-long': 'refused',
  'fee-above-node-maximum': 'refused',
  'not-standard': 'refused',
  'already-sent': 'sent',
  'replacement-fee-too-low': 'unclear',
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
};

/** The node's refusal as ordpool-sdk's `broadcastVia` words it: electrs answers each with 400. */
const NODE_ANSWER = /^broadcast HTTP 400: /u;

/**
 * What a failed broadcast says about its coins. Only the busy API, which
 * forwards nothing, and a reason that stands on the list above are a refusal;
 * every other error leaves it open.
 */
export function outcomeOfFailure(err: unknown): BroadcastOutcome {
  if (err instanceof BroadcastNotSentError) return 'refused';
  if (!(err instanceof Error) || !NODE_ANSWER.test(err.message)) return 'unclear';
  const { code } = describeTxFailure(err.message);
  return Object.hasOwn(OUTCOME_OF_REASON, code) ? OUTCOME_OF_REASON[code] : 'unclear';
}
