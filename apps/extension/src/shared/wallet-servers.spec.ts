import { describe, expect, it } from 'vitest';

import {
  bitcoinNetworks,
  defaultNetworksKeyedById,
  isListedServer,
  ownComputerHosts,
  requireServerFor,
  serverFor,
  walletServers,
} from '@leather.io/models';

const purposes = Array.from(new Set(walletServers.map(server => server.purpose)));

describe('the table of servers', () => {
  it('names each server, what it is asked for and on which networks', () => {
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
      'bitcoin-api http://localhost:3011 regtest',
      'transaction-socket ws://localhost:3011/v1/ws regtest',
      'ord http://localhost:8081 regtest',
      'cat21-ord http://localhost:8080 regtest',
      'orderbook http://localhost:3333 regtest',
    ]);
  });

  it('has one server at most for a purpose on a network', () => {
    for (const network of bitcoinNetworks) {
      for (const purpose of purposes) {
        const servers = walletServers.filter(
          server => server.purpose === purpose && server.networks.includes(network)
        );
        expect(`${network} ${purpose} ${servers.length <= 1}`).toBe(`${network} ${purpose} true`);
        expect(serverFor(purpose, network)).toBe(servers[0]?.url ?? null);
      }
    }
  });

  it.each(['testnet3', 'testnet4', 'signet', 'testnet'] as const)(
    'has no server for cats, content, asks and bids on %s',
    network => {
      for (const purpose of ['ord', 'cat21-ord', 'orderbook'] as const) {
        expect(serverFor(purpose, network)).toBeNull();
        expect(() => requireServerFor(purpose, network)).toThrow(`no ${purpose} server for`);
      }
    }
  );

  it('gives every built-in network its bitcoin API and the socket below it', () => {
    for (const { id, chain } of Object.values(defaultNetworksKeyedById)) {
      const { bitcoinNetwork, bitcoinUrl } = chain.bitcoin;
      expect(`${id} ${bitcoinUrl}`).toBe(`${id} ${serverFor('bitcoin-api', bitcoinNetwork)}`);
      expect(`${id} ${serverFor('transaction-socket', bitcoinNetwork)}`).toBe(
        `${id} ${bitcoinUrl.replace(/^http/u, 'ws')}/v1/ws`
      );
    }
  });

  it.each([
    'https://api.ordpool.space/api',
    'https://api.ordpool.space/api/address/bc1q/utxo',
    'https://api.ordpool.space/api/v1/fees/precise',
    'https://api.ordpool.space/api/v1/historical-price?currency=USD&timestamp=1766480000',
    'https://ord.ordpool.space/output/ab:0',
    'https://ord.cat21.space/address/bc1q',
    'https://backend2.cat21.space/api/v1/asks',
    'https://mempool.space/testnet/api/address/tb1q/txs',
    'https://mempool.space/testnet4/api/address/tb1q/txs',
    'https://mempool.space/signet/api/address/tb1q/txs',
    'wss://api.ordpool.space/api/v1/ws',
    'wss://mempool.space/signet/api/v1/ws',
  ])('lets a listed host and path pass: %s', url => {
    expect(isListedServer(url)).toBe(true);
  });

  it.each([
    'https://example.org/',
    'https://api.ordpool.space.example.org/api/address/bc1q',
    'https://sub.api.ordpool.space/api/address/bc1q',
    'https://ordpool.space/api/address/bc1q',
    'http://api.ordpool.space/api/address/bc1q',
    'https://api.ordpool.space:8443/api/address/bc1q',
    'https://api.ordpool.space@example.org/api',
    'https://api.ordpool.space/apis',
    'https://api.ordpool.space/',
    'wss://api.ordpool.space/api',
    'https://mempool.space/api/address/bc1q',
    'https://mempool.space/testnet4/../api/address/bc1q',
    'https://mempool.space/testnet4/api/%2e%2e/%2e%2e/api/address/bc1q',
    'http://mempool.space/testnet4/api/address/tb1q',
    'http://localhost.example.org/',
    'http://localhost@example.org/',
    'https://localhost:3011/',
    'http://[::1]:3011/',
    'ftp://localhost/',
    'address/bc1q',
    '',
  ])('refuses another host, path or protocol: %s', url => {
    expect(isListedServer(url)).toBe(false);
  });

  it('lets this computer pass on every port, over http and ws', () => {
    expect(ownComputerHosts).toEqual(['localhost', '127.0.0.1']);
    for (const url of ['http://localhost:3999/api', 'http://127.0.0.1/x', 'ws://localhost:1/ws']) {
      expect(isListedServer(url)).toBe(true);
    }
  });

  it.todo('is the only product code that writes the address of a server');
  it.todo('has each link that opens a tab named singly');
});
