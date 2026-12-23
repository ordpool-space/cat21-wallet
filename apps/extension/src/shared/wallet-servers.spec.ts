import { describe, expect, it } from 'vitest';

import {
  type BitcoinNetwork,
  bitcoinApiUrl,
  bitcoinNetworks,
  defaultNetworksKeyedById,
  isListedServer,
  isServerOfNetwork,
  serverFor,
  walletServers,
} from '@leather.io/models';

/** The bitcoin network with the bitcoin API the wallet ships for it. */
function on(bitcoinNetwork: BitcoinNetwork, bitcoinUrl?: string) {
  return {
    bitcoinNetwork,
    bitcoinUrl: bitcoinUrl ?? serverFor('bitcoin-api', bitcoinNetwork) ?? '',
  };
}

/** The networks that may ask `url`. */
function askedBy(url: string) {
  return bitcoinNetworks.filter(network => isServerOfNetwork(url, on(network)));
}

describe('the servers of the wallet', () => {
  it('are these, each for these networks', () => {
    expect(
      walletServers.map(({ purpose, url, networks }) => `${purpose} ${url} ${networks.join(' ')}`)
    ).toEqual([
      'price https://api.ordpool.space/api/v1/prices mainnet testnet3 testnet4 signet regtest',
      'price-history https://api.ordpool.space/api/v1/historical-price mainnet testnet3 testnet4 signet regtest',
      'bitcoin-api https://api.ordpool.space/api mainnet',
      'transaction-socket wss://api.ordpool.space/api/v1/ws mainnet',
      'ord https://ord.ordpool.space mainnet',
      'cat21-ord https://ord.cat21.space mainnet',
      'orderbook https://backend2.cat21.space mainnet',
      'bitcoin-api https://mempool.space/testnet/api testnet3',
      'transaction-socket wss://mempool.space/testnet/api/v1/ws testnet3',
      'bitcoin-api https://mempool.space/testnet4/api testnet4',
      'transaction-socket wss://mempool.space/testnet4/api/v1/ws testnet4',
      'bitcoin-api https://mempool.space/signet/api signet',
      'transaction-socket wss://mempool.space/signet/api/v1/ws signet',
      'bitcoin-api http://localhost:3010 regtest',
      'transaction-socket ws://localhost:3010/v1/ws regtest',
      'ord http://localhost:8081 regtest',
      'cat21-ord http://localhost:8080 regtest',
      'orderbook http://localhost:3333 regtest',
    ]);
  });

  it.each([
    ['https://api.ordpool.space/api/address/bc1q/utxo', ['mainnet']],
    ['https://api.ordpool.space/api/v1/fees/precise', ['mainnet']],
    ['https://ord.ordpool.space/output/ab:0', ['mainnet']],
    ['https://ord.cat21.space/address/bc1q', ['mainnet']],
    ['https://backend2.cat21.space/api/asks', ['mainnet']],
    ['https://mempool.space/testnet/api/address/tb1q/txs', ['testnet3']],
    ['https://mempool.space/testnet4/api/address/tb1q/txs', ['testnet4']],
    ['https://mempool.space/signet/api/address/tb1q/txs', ['signet']],
    ['wss://mempool.space/signet/api/v1/ws', ['signet']],
    ['http://localhost:3010/address/bcrt1q/utxo', ['regtest']],
    ['ws://localhost:3010/v1/ws', ['regtest']],
    ['http://localhost:3333/api/asks', ['regtest']],
  ])('%s is asked by %j only', (url, networks) => {
    expect(askedBy(url)).toEqual(networks);
  });

  it.each([
    'https://api.ordpool.space/api/v1/prices',
    'https://api.ordpool.space/api/v1/historical-price?currency=USD&timestamp=1766480000',
  ])('the price is asked by every network: %s', url => {
    expect(askedBy(url)).toEqual([...bitcoinNetworks]);
  });

  it.each([
    'https://api.ordpool.space/api/v1/prices?address=bc1q',
    'https://api.ordpool.space/api/v1/historical-price?currency=bc1q&timestamp=1766480000',
    'https://api.ordpool.space/api/v1/historical-price?currency=USD&timestamp=bc1q',
    'https://api.ordpool.space/api/v1/historical-price?currency=USD&currency=USD&timestamp=1',
  ])('a price request with anything else in it is asked by nobody: %s', url => {
    expect(askedBy(url)).toEqual([]);
    expect(isListedServer(url)).toBe(false);
  });

  it.each([
    'https://api.ordpool.space/api/v1/prices/',
    'https://api.ordpool.space/api/v1/prices/bc1q',
    'https://api.ordpool.space/api/v1/prices2',
  ])('a path that only begins like the price stays with mainnet: %s', url => {
    expect(askedBy(url)).toEqual(['mainnet']);
  });

  it.each([
    'https://example.org/',
    'https://api.ordpool.space.example.org/api/address/bc1q',
    'https://sub.api.ordpool.space/api/address/bc1q',
    'https://ordpool.space/api/address/bc1q',
    'http://api.ordpool.space/api/address/bc1q',
    'https://api.ordpool.space:8443/api/address/bc1q',
    'https://user@api.ordpool.space/api/address/bc1q',
    'https://api.ordpool.space/apis',
    'https://api.ordpool.space/',
    'https://mempool.space/api/address/bc1q',
    'https://mempool.space/testnet4/../api/address/bc1q',
    'https://mempool.space/testnet4/api/%2e%2e/%2e%2e/api/address/bc1q',
    'https://mempool.space/testnet4/api/..%2f..%2fapi/address/bc1q',
    'https://mempool.space/testnet4/api/..%5c..%5capi/address/bc1q',
    'https://mempool.space:444/testnet4/api/address/tb1q',
    'http://mempool.space/testnet4/api/address/tb1q',
    'http://localhost.example.org/',
    'http://127.0.0.1.example.org/',
    'http://localhost@example.org/',
    'http://user@localhost:3010/',
    'https://localhost:3010/',
    'http://[::1]:3010/',
    'ftp://localhost/',
    'address/bc1q',
    '',
  ])('nobody asks %s', url => {
    expect(isListedServer(url)).toBe(false);
    expect(askedBy(url)).toEqual([]);
  });

  it.each(['http://localhost:3010/', 'http://127.0.0.1:9999/x', 'ws://localhost:1/v1/ws'])(
    'a server on this computer is listed: %s',
    url => {
      expect(isListedServer(url)).toBe(true);
    }
  );
});

describe('the bitcoin API a person entered', () => {
  const entered = on('signet', 'http://127.0.0.1:3999/api');

  it('is asked on this computer, for its own network only', () => {
    expect(bitcoinApiUrl(entered)).toBe('http://127.0.0.1:3999/api');
    expect(isServerOfNetwork('http://127.0.0.1:3999/api/address/tb1q', entered)).toBe(true);
    expect(isServerOfNetwork('ws://127.0.0.1:3999/api/v1/ws', entered)).toBe(true);
    expect(isServerOfNetwork('http://127.0.0.1:3010/address/tb1q', entered)).toBe(false);
    expect(askedBy('http://127.0.0.1:3999/api/address/tb1q')).toEqual([]);
  });

  it.each([
    ['signet', 'https://example.org/api'],
    ['signet', 'http://localhost.example.org/api'],
    ['signet', 'https://mempool.space/testnet4/api'],
    ['mainnet', 'https://mempool.space/api'],
    ['testnet4', 'https://api.ordpool.space/api'],
    ['regtest', ''],
  ] as const)('is not asked for %s at %s', (network, url) => {
    expect(bitcoinApiUrl(on(network, url))).toBeNull();
    if (url) expect(isServerOfNetwork(`${url}/address/x`, on(network, url))).toBe(false);
  });

  it('is the address of the table for each network the wallet ships', () => {
    for (const { chain, id } of Object.values(defaultNetworksKeyedById)) {
      const { bitcoinNetwork, bitcoinUrl } = chain.bitcoin;
      expect(`${id} ${bitcoinApiUrl({ bitcoinNetwork, bitcoinUrl })}`).toBe(
        `${id} ${serverFor('bitcoin-api', bitcoinNetwork)}`
      );
    }
  });
});
