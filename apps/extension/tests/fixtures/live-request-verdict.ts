/** The hosts of a URL that name this machine, as `URL` spells them. */
const loopbackHosts = ['localhost', '127.0.0.1', '[::1]'];
/** Playwright reports the IPv6 loopback in brackets. */
const loopbackAddresses = ['127.0.0.1', '::1', '[::1]'];

/**
 * The address a response came from: none when a route answered, and
 * `unreadable` when its page closed before it was asked for.
 */
export type ResponsePeer = { address: string } | 'none' | 'unreadable';

/**
 * Whether a finished request reached another machine. An address outside this
 * one is live, whatever the URL says. Without a readable address the URL
 * decides: one that names this machine cannot have left it, and any other may
 * have, so it stays `unresolved`.
 */
export function liveRequestVerdict(url: URL, peer: ResponsePeer): 'local' | 'live' | 'unresolved' {
  if (peer === 'none') return 'local';
  if (peer === 'unreadable') return loopbackHosts.includes(url.hostname) ? 'local' : 'unresolved';
  return loopbackAddresses.includes(peer.address) ? 'local' : 'live';
}
