import type { BitcoinNetwork } from './network.model';

/* HACK -- Cat21: every server the wallet asks, in one table: the address, what
   for, for which networks and by which code. No other file names a server. A
   caller gets its address here (`serverFor`, `bitcoinApiUrl`), every request is
   checked here before it is sent (`isListedServer`, `isServerOfNetwork`; the
   extension stands them around the browser's own functions in
   `apps/extension/src/shared/server-guard.ts`), and the policy and the host
   permissions of the extension are written from the same table
   (`apps/extension/scripts/generate-manifest.js`). */

/** What a server is asked for. */
export type ServerPurpose =
  | 'bitcoin-api'
  | 'transaction-socket'
  | 'price'
  | 'price-history'
  | 'ord'
  | 'cat21-ord'
  | 'orderbook';

interface WalletServer {
  /** Origin and path. */
  url: string;
  purpose: ServerPurpose;
  /** The networks it answers for; no other network asks it. */
  networks: readonly BitcoinNetwork[];
  /** The code that asks it. */
  caller: string;
  /**
   * Set where only this very path is asked, with these query parameters and no
   * others. Without it the wallet asks this path and the paths below it.
   */
  query?: Readonly<Record<string, RegExp>>;
}

const bitcoinApi = {
  purpose: 'bitcoin-api',
  caller: 'coins, history, transactions, fee rates and broadcast',
} as const;
const transactionSocket = {
  purpose: 'transaction-socket',
  caller: 'the transaction monitor of the service worker',
} as const;
const ord = {
  purpose: 'ord',
  caller: 'the content scan of a coin: inscriptions, runes and rare sats',
} as const;
const cat21Ord = {
  purpose: 'cat21-ord',
  caller: 'the cats of an address and the content scan of a coin',
} as const;
const orderbook = { purpose: 'orderbook', caller: 'asks and bids' } as const;
/** A price names no account, no coin and no address, so every network shows it. */
const everyNetwork = ['mainnet', 'testnet3', 'testnet4', 'signet', 'regtest'] as const;

/**
 * The table. A network without a server for a purpose asks nobody. Regtest
 * runs on this computer, with the ports of ordpool-sdk's
 * `e2e/docker-compose.regtest.yml` and of cat21-indexer's backend.
 */
export const walletServers: readonly WalletServer[] = [
  {
    url: 'https://api.ordpool.space/api/v1/prices',
    purpose: 'price',
    networks: everyNetwork,
    caller: 'the BTC price',
    query: {},
  },
  {
    url: 'https://api.ordpool.space/api/v1/historical-price',
    purpose: 'price-history',
    networks: everyNetwork,
    caller: 'the change of the BTC price over a day',
    query: { currency: /^USD$/u, timestamp: /^\d{1,10}$/u },
  },

  { url: 'https://api.ordpool.space/api', networks: ['mainnet'], ...bitcoinApi },
  { url: 'wss://api.ordpool.space/api/v1/ws', networks: ['mainnet'], ...transactionSocket },
  { url: 'https://ord.ordpool.space', networks: ['mainnet'], ...ord },
  { url: 'https://ord.cat21.space', networks: ['mainnet'], ...cat21Ord },
  { url: 'https://backend2.cat21.space', networks: ['mainnet'], ...orderbook },

  { url: 'https://mempool.space/testnet/api', networks: ['testnet3'], ...bitcoinApi },
  { url: 'wss://mempool.space/testnet/api/v1/ws', networks: ['testnet3'], ...transactionSocket },
  { url: 'https://mempool.space/testnet4/api', networks: ['testnet4'], ...bitcoinApi },
  { url: 'wss://mempool.space/testnet4/api/v1/ws', networks: ['testnet4'], ...transactionSocket },
  { url: 'https://mempool.space/signet/api', networks: ['signet'], ...bitcoinApi },
  { url: 'wss://mempool.space/signet/api/v1/ws', networks: ['signet'], ...transactionSocket },

  { url: 'http://localhost:3010', networks: ['regtest'], ...bitcoinApi },
  { url: 'ws://localhost:3010/v1/ws', networks: ['regtest'], ...transactionSocket },
  { url: 'http://localhost:8081', networks: ['regtest'], ...ord },
  { url: 'http://localhost:8080', networks: ['regtest'], ...cat21Ord },
  { url: 'http://localhost:3333', networks: ['regtest'], ...orderbook },
];

/** The names of this computer. A person can enter a bitcoin API on any port of it. */
export const ownComputerHosts: readonly string[] = ['localhost', '127.0.0.1'];

/** The network the wallet is on, with the address of the bitcoin API stored for it. */
interface AskingNetwork {
  bitcoinNetwork: BitcoinNetwork;
  bitcoinUrl: string;
}

function parseServer(url: string): URL | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  return parsed.username === '' && parsed.password === '' ? parsed : null;
}

function isOwnComputer(asked: URL): boolean {
  return (
    (asked.protocol === 'http:' || asked.protocol === 'ws:') &&
    ownComputerHosts.includes(asked.hostname)
  );
}

/** Whether `url` is a server on this computer, over http or ws. */
export function isOnOwnComputer(url: string): boolean {
  const asked = parseServer(url);
  return asked !== null && isOwnComputer(asked);
}

function hasOnlyQuery(asked: URL, query: Readonly<Record<string, RegExp>>): boolean {
  const names = [...asked.searchParams.keys()];
  return (
    new Set(names).size === names.length &&
    names.every(
      name => Object.hasOwn(query, name) && query[name].test(asked.searchParams.get(name) ?? '')
    )
  );
}

/**
 * Whether one of `servers` answers `asked`. Both are compared as parsed
 * addresses, so a path with `..` counts as the path it leads to. A row with a
 * query decides alone about its path.
 */
function isAnsweredBy(asked: URL, servers: readonly WalletServer[]): boolean {
  // A server may read an encoded slash or dot as part of the path.
  if (/%2e|%2f|%5c/iu.test(asked.pathname)) return false;
  const sameHost = servers
    .map(server => ({ server, listed: new URL(server.url) }))
    .filter(({ listed }) => asked.protocol === listed.protocol && asked.host === listed.host);
  const exact = sameHost.find(
    ({ server, listed }) => server.query && asked.pathname === listed.pathname
  );
  if (exact?.server.query) return hasOnlyQuery(asked, exact.server.query);
  return sameHost.some(({ server, listed }) => {
    if (server.query) return false;
    const path = listed.pathname.replace(/\/$/u, '');
    return asked.pathname === path || asked.pathname.startsWith(`${path}/`);
  });
}

/** Whether any network of the wallet asks `url`: the table names it, or it is on this computer. */
export function isListedServer(url: string): boolean {
  const asked = parseServer(url);
  return asked !== null && (isOwnComputer(asked) || isAnsweredBy(asked, walletServers));
}

/**
 * Whether the wallet asks `url` while it is on `network`: the table names it
 * for this bitcoin network, or it is the bitcoin API on this computer that the
 * person entered for it.
 */
export function isServerOfNetwork(url: string, network: AskingNetwork): boolean {
  const asked = parseServer(url);
  if (asked === null) return false;
  const servers = walletServers.filter(server => server.networks.includes(network.bitcoinNetwork));
  if (isAnsweredBy(asked, servers)) return true;
  const entered = parseServer(network.bitcoinUrl);
  return (
    entered !== null &&
    isOwnComputer(entered) &&
    isOwnComputer(asked) &&
    asked.host === entered.host
  );
}

/** The server that `network` asks for `purpose`, or null when there is none. */
export function serverFor(purpose: ServerPurpose, network: BitcoinNetwork): string | null {
  const server = walletServers.find(
    listed => listed.purpose === purpose && listed.networks.includes(network)
  );
  return server?.url ?? null;
}

/** What a caller gets that asks for a server its network does not have. */
export class NoServerError extends Error {
  constructor(purpose: ServerPurpose, network: BitcoinNetwork) {
    super(`no ${purpose} server for ${network}`);
    this.name = 'NoServerError';
  }
}

/** `serverFor`, for a caller that cannot go on without the server. */
export function requireServerFor(purpose: ServerPurpose, network: BitcoinNetwork): string {
  const server = serverFor(purpose, network);
  if (server === null) throw new NoServerError(purpose, network);
  return server;
}

/**
 * The bitcoin API of a network: the table's for this bitcoin network, or one
 * on this computer that the person entered. No other address is asked: null.
 */
export function bitcoinApiUrl({ bitcoinNetwork, bitcoinUrl }: AskingNetwork): string | null {
  const entered = bitcoinUrl.replace(/\/+$/u, '');
  if (isOnOwnComputer(entered)) return entered;
  return entered === serverFor('bitcoin-api', bitcoinNetwork) ? entered : null;
}
