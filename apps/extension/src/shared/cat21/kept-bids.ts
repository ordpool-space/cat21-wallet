import { SendRefusedError } from './send-refusals';

/** The signed bids that are not posted yet, by the request each was signed for (`bidRequestOf`). */
type KeptBids<Bid> = Map<string, Bid>;

/** The tries to post one signed bid that may have reached the orderbook. */
export interface BidTries {
  /** Counted right before a try leaves, and taken back only by a sure refusal of that try. */
  open: number;
}

/** A signed bid with its tries, in memory only: both are gone together. */
export interface KeptBid<Bid> {
  bid: Bid;
  tries: BidTries;
}

/**
 * The bids an agent had signed and that are not posted yet, or not surely. The same
 * request posts the same signed bid again: it needs no other coin, no second signature
 * and no second booking. In memory only.
 */
export function createKeptBids<Bid>() {
  let current: KeptBids<Bid> = new Map();
  return {
    /** For one call. What a call keeps after `forgetAll` is of no use to a later one. */
    forCall(): KeptBids<Bid> {
      return current;
    },
    forgetAll(): void {
      current = new Map();
    },
  };
}

interface AskedFor {
  /** The unlock the bid is signed in; null in a window, whose bids go with it. */
  unlockId: string | null;
  accountId: string;
  /** The id of the network, since several test networks share one label. */
  networkId: string;
  /** The coin the cat is on, `txid:vout`. */
  catCoin: string;
}

/** One request to bid: who asks, for which coin, and every value of the bid. */
export function bidRequestOf(
  { unlockId, accountId, networkId, catCoin }: AskedFor,
  intent: object
): string {
  const values = Object.entries(intent).sort(([one], [other]) => (one < other ? -1 : 1));
  return JSON.stringify([unlockId, accountId, networkId, catCoin, values]);
}

/**
 * Whether a bid that could not be noted can be on the next try: the wallet only could not read
 * its state, or the limits for agents have to allow it again.
 */
export function canBeNotedLater(err: unknown): boolean {
  const refusal = err instanceof Error && !(err instanceof SendRefusedError) ? err.cause : err;
  return (
    refusal instanceof SendRefusedError &&
    ['spent-coins-unreadable', 'storage-failed', 'limits-changed'].includes(refusal.reason)
  );
}

/** Added to why a post failed: nobody knows whether the bid arrived, and the signed bid is kept. */
export const BID_IS_KEPT =
  'The orderbook did not confirm the bid, so it may or may not be posted (the same request posts the same signed bid again).';

/**
 * What an agent hears of such a bid from a window. The signed bid goes with the window, so the
 * same request would sign another one.
 */
export const BID_MAY_BE_POSTED =
  "The orderbook did not confirm the bid, so it may or may not be posted. Do not bid on this cat again on your own: orderbook_bids does not show bids you placed. Ask the person to check the open bids on the cat's page on cat21.space first.";
