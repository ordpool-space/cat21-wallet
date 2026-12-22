import { afterEach, describe, expect, it, vi } from 'vitest';

import { contentReadEndedByLimit, readContentWithinLimit } from './content-read-signal';

const COIN = `${'1'.repeat(64)}:0`;

/** One read of the coin that the limit ends, or that fails before it. */
function failedRead(read: 'scan' | 'cat-coin', by: 'limit' | 'answer') {
  const controller = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
  return expect(
    readContentWithinLimit(read, COIN, () => {
      if (by === 'limit') controller.abort();
      return Promise.reject(new Error('not read'));
    })
  ).rejects.toThrow('not read');
}

describe('readContentWithinLimit', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await readContentWithinLimit('scan', COIN, () => Promise.resolve());
    await readContentWithinLimit('cat-coin', COIN, () => Promise.resolve());
  });

  it('gives one coin two minutes, and hands its answer on', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    expect(await readContentWithinLimit('scan', COIN, () => Promise.resolve('clean'))).toBe(
      'clean'
    );
    expect(timeout).toHaveBeenCalledWith(120_000);
    expect(contentReadEndedByLimit(COIN)).toBe(false);
  });

  it.each(['scan', 'cat-coin'] as const)('remembers a %s the limit ended', async read => {
    await failedRead(read, 'limit');
    expect(contentReadEndedByLimit(COIN)).toBe(true);
    expect(contentReadEndedByLimit(`${'2'.repeat(64)}:0`)).toBe(false);
  });

  it('a read that failed by itself is not one the limit ended', async () => {
    await failedRead('scan', 'answer');
    expect(contentReadEndedByLimit(COIN)).toBe(false);
  });

  it('a later read of the same kind counts, one of the other kind does not', async () => {
    await failedRead('scan', 'limit');
    await readContentWithinLimit('cat-coin', COIN, () => Promise.resolve());
    expect(contentReadEndedByLimit(COIN)).toBe(true);
    await readContentWithinLimit('scan', COIN, () => Promise.resolve());
    expect(contentReadEndedByLimit(COIN)).toBe(false);
  });
});
