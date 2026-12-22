import { describe, expect, it, vi } from 'vitest';

import { tellingSpends } from './after-broadcast';

/** A legacy transaction with one input, `11…11`:5, and one empty output. */
const RAW_TX = `0200000001${'11'.repeat(32)}0500000000ffffffff01${'00'.repeat(13)}`;

describe('the coins of a broadcast, noted before it is sent', () => {
  it('sends and notes nothing when the bytes are no transaction', async () => {
    const send = vi.fn(() => Promise.resolve('txid'));
    const hold = vi.fn(() => Promise.resolve());
    await expect(tellingSpends(send, { hold, settle: vi.fn() })('00')).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
  });

  it('sends nothing when the coins cannot be noted', async () => {
    const send = vi.fn(() => Promise.resolve('txid'));
    const settle = vi.fn();
    const hold = vi.fn(() => Promise.reject(new Error('not noted')));
    await expect(tellingSpends(send, { hold, settle })(RAW_TX)).rejects.toThrow('not noted');
    expect(send).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it('gives two tries of the same transaction their own ids', async () => {
    const hold = vi.fn((_attempt: { id: string }) => Promise.resolve());
    const send = tellingSpends(() => Promise.resolve('txid'), { hold, settle: vi.fn() });
    await send(RAW_TX);
    await send(RAW_TX);
    const [first, second] = hold.mock.calls.map(([attempt]) => attempt.id);
    expect(first).not.toBe(second);
  });
});
