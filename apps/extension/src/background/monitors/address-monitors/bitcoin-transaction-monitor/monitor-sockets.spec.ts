import { reconnectDelayMs } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import {
  MAX_TRACKED_ADDRESSES_PER_SOCKET,
  monitorSocketPlan,
  monitorSocketUrl,
} from './monitor-sockets';

describe('monitorSocketUrl', () => {
  it('is the WebSocket of the network’s own Bitcoin API, per network', () => {
    expect(monitorSocketUrl('https://api.ordpool.space/api')).toBe(
      'wss://api.ordpool.space/api/v1/ws'
    );
    expect(monitorSocketUrl('https://mempool.space/testnet/api')).toBe(
      'wss://mempool.space/testnet/api/v1/ws'
    );
    expect(monitorSocketUrl('https://mempool.space/testnet4/api')).toBe(
      'wss://mempool.space/testnet4/api/v1/ws'
    );
    expect(monitorSocketUrl('https://mempool.space/signet/api')).toBe(
      'wss://mempool.space/signet/api/v1/ws'
    );
  });

  it('keeps a plain http API on plain ws and ignores a trailing slash', () => {
    expect(monitorSocketUrl('http://localhost:8999/api/')).toBe('ws://localhost:8999/api/v1/ws');
  });

  it('has no socket at a server the wallet does not ask', () => {
    expect(monitorSocketUrl('https://node.example.org/api')).toBeNull();
    expect(monitorSocketUrl('https://api.ordpool.space.example.org/api')).toBeNull();
    expect(monitorSocketUrl('https://mempool.space/api')).toBeNull();
  });

  it('has no socket for an unreadable or non-http URL', () => {
    expect(monitorSocketUrl('not a url')).toBeNull();
    expect(monitorSocketUrl('ftp://example.org/api')).toBeNull();
  });
});

describe('monitorSocketPlan', () => {
  function address(n: number, bitcoinUrl = 'https://api.ordpool.space/api') {
    return { address: `bc1q${n}`, bitcoinUrl };
  }

  it('tracks every address of a network over one socket', () => {
    expect(monitorSocketPlan([address(1), address(2)])).toEqual([
      { url: 'wss://api.ordpool.space/api/v1/ws', addresses: ['bc1q1', 'bc1q2'] },
    ]);
  });

  it('opens one more socket for each further batch the backend accepts', () => {
    const many = Array.from({ length: MAX_TRACKED_ADDRESSES_PER_SOCKET + 1 }, (_, i) => address(i));
    const plan = monitorSocketPlan(many);
    expect(plan.map(socket => socket.addresses.length)).toEqual([
      MAX_TRACKED_ADDRESSES_PER_SOCKET,
      1,
    ]);
    expect(plan[1]?.addresses).toEqual([`bc1q${MAX_TRACKED_ADDRESSES_PER_SOCKET}`]);
  });

  it('tracks one address per socket on a host whose limit is unknown', () => {
    const testnet = 'https://mempool.space/testnet4/api';
    expect(monitorSocketPlan([address(1, testnet), address(2, testnet)])).toEqual([
      { url: 'wss://mempool.space/testnet4/api/v1/ws', addresses: ['bc1q1'] },
      { url: 'wss://mempool.space/testnet4/api/v1/ws', addresses: ['bc1q2'] },
    ]);
  });

  it('tracks each address once, and none without a readable network URL', () => {
    expect(monitorSocketPlan([address(1), address(1), address(2, 'not a url')])).toEqual([
      { url: 'wss://api.ordpool.space/api/v1/ws', addresses: ['bc1q1'] },
    ]);
  });

  it('has no socket for no addresses', () => {
    expect(monitorSocketPlan([])).toEqual([]);
  });
});

/** The monitor's reconnect delay is ordpool-sdk's; these are the values it relies on. */
describe('reconnectDelayMs', () => {
  it('starts at 2 s, doubles per attempt up to 60 s, and draws the upper half at random', () => {
    expect(reconnectDelayMs(0, () => 0)).toBe(1000);
    expect(reconnectDelayMs(0, () => 1)).toBe(2000);
    expect(reconnectDelayMs(1, () => 0)).toBe(2000);
    expect(reconnectDelayMs(1, () => 0.5)).toBe(3000);
    expect(reconnectDelayMs(4, () => 1)).toBe(32_000);
    expect(reconnectDelayMs(5, () => 0)).toBe(30_000);
    expect(reconnectDelayMs(5, () => 1)).toBe(60_000);
    expect(reconnectDelayMs(40, () => 1)).toBe(60_000);
  });
});
