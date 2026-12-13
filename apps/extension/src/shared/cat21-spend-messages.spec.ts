import { describe, expect, it, vi } from 'vitest';

import { bookOrRefuse } from './cat21-spend-messages';

const REQUEST = {
  source: 'cat21-spend' as const,
  kind: 'book-manual' as const,
  accountId: 'a1b2c3d4:0',
  psbtHex: '00',
  inputIndexes: 'all' as const,
  account: { paymentAddress: 'p', ordinalsAddress: 'o', ordinalsPublicKey: 'k' },
};

describe('bookOrRefuse: the popup signs only after the service worker booked', () => {
  it('resolves when the service worker booked', async () => {
    const send = vi.fn(() => Promise.resolve({ ok: true, sats: 20_000 }));
    await expect(bookOrRefuse(send, REQUEST)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledWith(REQUEST);
  });

  it('throws on a refusal, with its reason', async () => {
    const send = vi.fn(() => Promise.resolve({ ok: false, reason: 'over-limit' }));
    await expect(bookOrRefuse(send, REQUEST)).rejects.toThrow('spend-refused: over-limit');
  });

  it('throws on no answer or a malformed one: never reads it as booked', async () => {
    for (const answer of [undefined, null, { ok: true }, { ok: 'yes', sats: 1 }, 'ok']) {
      const send = vi.fn(() => Promise.resolve(answer));
      await expect(bookOrRefuse(send, REQUEST)).rejects.toThrow('spend-refused: no-answer');
    }
  });
});
