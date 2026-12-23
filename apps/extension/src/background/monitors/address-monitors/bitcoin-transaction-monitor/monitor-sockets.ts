/**
 * Which WebSockets the transaction monitor opens: the `/v1/ws` of the
 * network's own Bitcoin API (the network configuration's `bitcoinUrl`), one
 * socket per batch of addresses the backend tracks on one connection.
 */
import { isListedServer, requireServerFor } from '@leather.io/models';

/**
 * Addresses one `track-addresses` subscription may name on ordpool's backend,
 * which refuses more with `track-addresses-error` (`MEMPOOL.MAX_TRACKED_ADDRESSES`,
 * 100 in production: deploy-happyserver/ordpool-config.json).
 *
 * @knipignore -- also read by the spec, which knip does not count.
 */
export const MAX_TRACKED_ADDRESSES_PER_SOCKET = 100;

/** The socket whose subscription limit is known: ordpool's own API. */
const ordpoolSocket = requireServerFor('transaction-socket', 'mainnet');

/**
 * Addresses one socket at `url` tracks: the known limit on ordpool's backend,
 * one elsewhere, where the limit is unknown (the backend's code default is one).
 */
function addressesPerSocket(url: string): number {
  return url === ordpoolSocket ? MAX_TRACKED_ADDRESSES_PER_SOCKET : 1;
}

/**
 * The WebSocket of a mempool-style Bitcoin API at `bitcoinUrl`, or null when
 * there is none or the wallet does not ask it.
 *
 * @knipignore -- also read by the spec, which knip does not count.
 */
export function monitorSocketUrl(bitcoinUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(bitcoinUrl);
  } catch {
    return null;
  }
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  else return null;
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/v1/ws`;
  url.search = '';
  url.hash = '';
  // A stored address can name a server the wallet does not ask.
  return isListedServer(url.toString()) ? url.toString() : null;
}

interface MonitorSocketAddress {
  address: string;
  bitcoinUrl: string;
}

export interface MonitorSocket {
  url: string;
  addresses: string[];
}

/**
 * The sockets for `addresses`: per network WebSocket, each address once, in
 * batches the host accepts (`addressesPerSocket`). An address whose network
 * has no readable URL is not tracked.
 */
export function monitorSocketPlan(addresses: MonitorSocketAddress[]): MonitorSocket[] {
  const byUrl = new Map<string, Set<string>>();
  for (const { address, bitcoinUrl } of addresses) {
    const url = monitorSocketUrl(bitcoinUrl);
    if (url === null) continue;
    const set = byUrl.get(url) ?? new Set<string>();
    set.add(address);
    byUrl.set(url, set);
  }
  const plan: MonitorSocket[] = [];
  for (const [url, set] of byUrl) {
    const all = [...set];
    const batch = addressesPerSocket(url);
    for (let i = 0; i < all.length; i += batch) {
      plan.push({ url, addresses: all.slice(i, i + batch) });
    }
  }
  return plan;
}
