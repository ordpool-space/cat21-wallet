import { describe, expect, it, vi } from 'vitest';

import { keepScans } from './kept-scans';

describe(keepScans.name, () => {
  it('asks once per network and outpoint, calls that overlap included', async () => {
    const scan = vi.fn((network: string, outpoint: string) =>
      Promise.resolve(`${network}/${outpoint}`)
    );
    const kept = keepScans(scan);
    expect(await Promise.all([kept('mainnet', 'a:0'), kept('mainnet', 'a:0')])).toEqual([
      'mainnet/a:0',
      'mainnet/a:0',
    ]);
    expect(await kept('mainnet', 'a:1')).toBe('mainnet/a:1');
    expect(await kept('testnet', 'a:0')).toBe('testnet/a:0');
    expect(scan).toHaveBeenCalledTimes(3);
  });

  it('asks again after a scan that failed', async () => {
    const scan = vi.fn(() => Promise.resolve('clean'));
    scan.mockRejectedValueOnce(new Error('HTTP 503'));
    const kept = keepScans(scan);
    await expect(kept('mainnet', 'a:0')).rejects.toThrow('HTTP 503');
    expect(await kept('mainnet', 'a:0')).toBe('clean');
  });
});
