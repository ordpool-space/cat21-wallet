import { SendRefusedError } from './send-refusals';

/**
 * The bids whose post failed after their coins were noted. The seller could have one of
 * them all the same, so the same request posts the same signed bid again: it needs no
 * other coin and no second signature. In memory only, and of one unlock at a time.
 */
export function createKeptBids<Bid>() {
  let ofUnlock: string | null = null;
  const bids = new Map<string, Bid>();
  return {
    /** The bid of this very request, or null. */
    find(unlockId: string | null, request: string): Bid | null {
      return (unlockId === ofUnlock && bids.get(request)) || null;
    },
    keep(unlockId: string | null, request: string, bid: Bid): void {
      if (unlockId !== ofUnlock) bids.clear();
      ofUnlock = unlockId;
      bids.set(request, bid);
    },
    forget(request: string): void {
      bids.delete(request);
    },
  };
}

/** One request to bid: who asks on which network, and every value of the bid. */
export function bidRequestOf(accountId: string, network: string, intent: object): string {
  const values = Object.entries(intent).sort(([one], [other]) => (one < other ? -1 : 1));
  return JSON.stringify([accountId, network, values]);
}

/** Whether a bid that could not be noted can be on the next try: only its notes were not read. */
export function canBeNotedLater(err: unknown): boolean {
  const refusal = err instanceof Error && !(err instanceof SendRefusedError) ? err.cause : err;
  return refusal instanceof SendRefusedError && refusal.reason === 'spent-coins-unreadable';
}

/** Added to why a post failed while the signed bid is kept. */
export const BID_IS_KEPT = 'the same request posts the same signed bid again';
