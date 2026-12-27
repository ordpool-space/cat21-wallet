/* HACK -- Cat21: every server the wallet asks, in one table: host, what for,
   which caller, which networks. No other file of the wallet writes the address
   of a server. A caller takes its address from here for its network
   (`serverFor`), so a network without a row is not asked; the guard around the
   browser's ways to ask (`apps/extension/src/shared/server-guard.ts`) refuses
   what no row names (`isListedServer`); the policy and the host permissions of
   the extension are generated from it
   (`apps/extension/scripts/generate-manifest.js`). A new server is a new row
   and needs the maintainer's yes. */

/** What a server is asked for. */
type ServerPurpose =
  | 'bitcoin-api'
  | 'transaction-socket'
  | 'price'
  | 'price-history'
  | 'ord'
  | 'cat21-ord'
  | 'orderbook';

interface WalletServer {
  /** Origin and path. The wallet asks this path and the ones below it. */
  url: string;
  purpose: ServerPurpose;
  /** The code that asks it. */
  caller: string;
  /** The networks it answers for; no other network asks it. */
  networks: readonly ServerNetwork[];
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
  caller: 'the content check of a coin: inscriptions, runes and rare sats',
} as const;
const cat21Ord = {
  purpose: 'cat21-ord',
  caller: 'the cats of an address, a cat by its number, the content check of a coin',
} as const;
const orderbook = { purpose: 'orderbook', caller: 'asks and bids' } as const;
/** A price names no account, no coin and no address, so every network shows it. */
const everyNetwork = ['mainnet', 'testnet3', 'testnet4', 'signet', 'regtest'] as const;
/** The networks a row can name. */
type ServerNetwork = (typeof everyNetwork)[number];

/**
 * The table. Regtest runs on the person's own computer, on the ports of slot 0
 * of ordpool-sdk's regtest stack and of cat21-indexer's backend.
 */
export const walletServers: readonly WalletServer[] = [
  {
    url: 'https://api.ordpool.space/api/v1/prices',
    purpose: 'price',
    caller: 'the BTC price',
    networks: everyNetwork,
  },
  {
    url: 'https://api.ordpool.space/api/v1/historical-price',
    purpose: 'price-history',
    caller: 'the change of the BTC price over a day',
    networks: everyNetwork,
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

  { url: 'http://localhost:3011', networks: ['regtest'], ...bitcoinApi },
  { url: 'ws://localhost:3011/v1/ws', networks: ['regtest'], ...transactionSocket },
  { url: 'http://localhost:8081', networks: ['regtest'], ...ord },
  { url: 'http://localhost:8080', networks: ['regtest'], ...cat21Ord },
  { url: 'http://localhost:3333', networks: ['regtest'], ...orderbook },
];

/** The person's own computer, asked on every port: regtest, and a network the person entered. */
export const ownComputerHosts: readonly string[] = ['localhost', '127.0.0.1'];

/**
 * Whether the wallet may ask `url`: a row names its host and path, or it is on
 * the person's own computer. Compared as parsed addresses, so a path with `..`
 * counts as the path it leads to.
 */
export function isListedServer(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, host, hostname, pathname } = new URL(url);
  if (['http:', 'ws:'].includes(protocol) && ownComputerHosts.includes(hostname)) return true;
  return walletServers.some(server => {
    const listed = new URL(server.url);
    const path = listed.pathname.replace(/\/$/u, '');
    return (
      protocol === listed.protocol &&
      host === listed.host &&
      (pathname === path || pathname.startsWith(`${path}/`))
    );
  });
}

/**
 * The server `network` asks for `purpose`, or null when it asks nobody. The
 * mode `testnet` stands for testnet3 and testnet4 together and names no row,
 * so it asks nobody for cats, content, asks and bids, as each of the two does.
 */
export function serverFor(
  purpose: ServerPurpose,
  network: ServerNetwork | 'testnet'
): string | null {
  const server = walletServers.find(
    listed => listed.purpose === purpose && listed.networks.some(name => name === network)
  );
  return server?.url ?? null;
}

/** What a person or an agent reads on a network without a cat21-ord. */
export const catsNotListedSentence = 'Cats are not listed on this network.';
/** What a person or an agent reads on a network without an orderbook. */
export const noOrderbookSentence = 'There is no orderbook on this network.';

function noServerText(purpose: ServerPurpose, network: ServerNetwork | 'testnet') {
  if (purpose === 'cat21-ord') return catsNotListedSentence;
  if (purpose === 'orderbook') return noOrderbookSentence;
  return `no ${purpose} server for ${network}`;
}

/** The table names no server for the purpose on the network, so nobody was asked. */
export class NoServerError extends Error {
  constructor(
    readonly purpose: ServerPurpose,
    network: ServerNetwork | 'testnet'
  ) {
    super(noServerText(purpose, network));
  }
}

/** `serverFor`, for a caller that cannot go on without the server: rejects with `NoServerError`. */
export function requireServerFor(
  purpose: ServerPurpose,
  network: ServerNetwork | 'testnet'
): string {
  const server = serverFor(purpose, network);
  if (server === null) throw new NoServerError(purpose, network);
  return server;
}
