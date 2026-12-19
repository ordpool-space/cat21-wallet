import { describe, expect, it, vi } from 'vitest';

import { AGENT_UTXO_REUSE_MS, createAgentUtxoCache } from './agent-utxo-cache';

function setup() {
  let clock = 0;
  const read = vi.fn((key: string) => Promise.resolve(`coins of ${key} at ${clock}`));
  const cache = createAgentUtxoCache({ read, keyOf: key => key, now: () => clock });
  return {
    cache,
    read,
    advance(ms: number) {
      clock += ms;
    },
  };
}

describe('createAgentUtxoCache', () => {
  it('hands out the last successful read for 30 s', async () => {
    const { cache, read, advance } = setup();
    expect(AGENT_UTXO_REUSE_MS).toBe(30_000);
    expect(await cache.get('a')).toBe('coins of a at 0');
    advance(AGENT_UTXO_REUSE_MS - 1);
    expect(await cache.get('a')).toBe('coins of a at 0');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads again after 30 s, and per account', async () => {
    const { cache, read, advance } = setup();
    await cache.get('a');
    advance(AGENT_UTXO_REUSE_MS);
    expect(await cache.get('a')).toBe(`coins of a at ${AGENT_UTXO_REUSE_MS}`);
    expect(await cache.get('b')).toBe(`coins of b at ${AGENT_UTXO_REUSE_MS}`);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('after a failed read, rejects and never hands out the earlier state', async () => {
    const { cache, read, advance } = setup();
    await cache.get('a');
    advance(AGENT_UTXO_REUSE_MS);
    read.mockRejectedValueOnce(new Error('Bitcoin API (https://api.ordpool.space): HTTP 503'));
    await expect(cache.get('a')).rejects.toThrow('HTTP 503');
    // Within the window of the failure the old state stays gone: a new read runs.
    read.mockRejectedValueOnce(new Error('Bitcoin API (https://api.ordpool.space): HTTP 429'));
    await expect(cache.get('a')).rejects.toThrow('HTTP 429');
    expect(await cache.get('a')).toBe(`coins of a at ${AGENT_UTXO_REUSE_MS}`);
    expect(read).toHaveBeenCalledTimes(4);
  });
});
