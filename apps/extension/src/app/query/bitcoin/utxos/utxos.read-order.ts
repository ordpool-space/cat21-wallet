import { type QueryClient, type QueryKey, hashKey } from '@tanstack/react-query';

/** Which reads of one account's coins started when, so an older one never replaces a newer one. */
interface CoinReadOrder {
  /** The start of the query's own last read. */
  ownRead: number;
  /** The start of the read whose coins the query holds. */
  kept: number;
}

let started = 0;

/** The number of a read that starts now; a later read has a higher one. */
export function startCoinRead(): number {
  started += 1;
  return started;
}

const orders = new WeakMap<QueryClient, Map<string, CoinReadOrder>>();

export function coinReadOrderOf(client: QueryClient, queryKey: QueryKey): CoinReadOrder {
  const ofClient = orders.get(client) ?? new Map<string, CoinReadOrder>();
  orders.set(client, ofClient);
  const hash = hashKey(queryKey);
  const order = ofClient.get(hash) ?? { ownRead: 0, kept: 0 };
  ofClient.set(hash, order);
  return order;
}
