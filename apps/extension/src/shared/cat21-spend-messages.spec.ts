import { describe, expect, it, vi } from 'vitest';

import { CAT21_SPEND_PORT, askOverCat21SpendPort, bookOrRefuse } from './cat21-spend-messages';

const REQUEST = {
  source: 'cat21-spend' as const,
  kind: 'book-manual' as const,
  accountId: 'a1b2c3d4:0',
  psbtHex: '00',
  inputIndexes: 'all' as const,
  coinAddresses: { [`${'aa'.repeat(32)}:0`]: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' },
  account: { paymentAddress: 'p', ordinalsAddress: 'o', ordinalsPublicKey: 'k' },
};

describe('bookOrRefuse: the popup signs only after the service worker booked', () => {
  it('answers the sats the service worker booked', async () => {
    const send = vi.fn(() => Promise.resolve({ ok: true, sats: 20_000 }));
    await expect(bookOrRefuse(send, REQUEST)).resolves.toBe(20_000);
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

function fakePort() {
  const onMessage: ((message: unknown) => void)[] = [];
  const onDisconnect: (() => void)[] = [];
  return {
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (l: (message: unknown) => void) => onMessage.push(l) },
    onDisconnect: { addListener: (l: () => void) => onDisconnect.push(l) },
    reply: (message: unknown) => onMessage.forEach(l => l(message)),
    close: () => onDisconnect.forEach(l => l()),
  };
}

describe('a refused booking says whether the spend may be booked all the same', () => {
  it.each([
    [{ ok: false, reason: 'booking-unclear' }, true],
    [undefined, true],
    [{ ok: false, reason: 'over-limit' }, false],
    [{ ok: false, reason: 'account-changed' }, false],
  ])('%j: %s', async (answer, isBookingUnclear) => {
    const booking = bookOrRefuse(() => Promise.resolve(answer), REQUEST);
    await expect(booking).rejects.toMatchObject({ name: 'SpendRefusedError', isBookingUnclear });
  });
});

describe('askOverCat21SpendPort: one question over its own port to the service worker', () => {
  it('connects on the spend port, sends the question, answers the first reply and disconnects', async () => {
    const port = fakePort();
    const connect = vi.fn(() => port);
    const answer = askOverCat21SpendPort(connect, REQUEST);
    expect(connect).toHaveBeenCalledWith({ name: CAT21_SPEND_PORT });
    expect(port.postMessage).toHaveBeenCalledWith(REQUEST);
    port.reply({ ok: true, sats: 7 });
    await expect(answer).resolves.toEqual({ ok: true, sats: 7 });
    expect(port.disconnect).toHaveBeenCalled();
  });

  it('a port closed without a reply answers nothing, which bookOrRefuse refuses', async () => {
    const port = fakePort();
    const booking = bookOrRefuse(message => askOverCat21SpendPort(() => port, message), REQUEST);
    port.close();
    await expect(booking).rejects.toThrow('spend-refused: no-answer');
  });
});
