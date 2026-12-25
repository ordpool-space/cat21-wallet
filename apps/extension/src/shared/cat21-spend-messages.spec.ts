import { describe, expect, it, vi } from 'vitest';

import {
  CAT21_SPEND_PORT,
  askIfInUse,
  askOverCat21SpendPort,
  bookOrRefuse,
} from './cat21-spend-messages';

const REQUEST = {
  source: 'cat21-spend' as const,
  kind: 'book-manual' as const,
  accountId: 'a1b2c3d4:0',
  networkId: 'mainnet',
  psbtHex: '00',
  inputIndexes: 'all' as const,
  account: { paymentAddress: 'p', ordinalsAddress: 'o', ordinalsPublicKey: 'k' },
  requestId: null,
  isTicked: false,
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

  it.each([
    [5, 'spend-refused: agent-locked, opens at 5'],
    [{ atLeast: 5 }, 'spend-refused: agent-locked, opens at least at 5'],
    [null, 'spend-refused: agent-locked'],
    ['soon', 'spend-refused: no-answer'],
  ])('a damaged ledger that opens at %j', async (opensAt, message) => {
    const send = vi.fn(() => Promise.resolve({ ok: false, reason: 'agent-locked', opensAt }));
    await expect(bookOrRefuse(send, REQUEST)).rejects.toEqual(new Error(message));
  });

  it('throws on no answer or a malformed one: never reads it as booked', async () => {
    for (const answer of [undefined, null, { ok: true }, { ok: 'yes', sats: 1 }, 'ok']) {
      const send = vi.fn(() => Promise.resolve(answer));
      await expect(bookOrRefuse(send, REQUEST)).rejects.toThrow('spend-refused: no-answer');
    }
  });
});

describe('askIfInUse', () => {
  const request = {
    source: 'cat21-spend' as const,
    kind: 'in-use' as const,
    accountId: 'a1b2c3d4:0',
    networkId: 'mainnet',
  };
  it.each([
    ['a refusal', { ok: false, reason: 'account-changed' }, 'account-changed'],
    ['no answer', undefined, 'no-answer'],
  ])('throws on %s', async (_, reply, reason) => {
    await expect(askIfInUse(() => Promise.resolve(reply), request)).rejects.toThrow(reason);
  });
  it('resolves on a yes', async () => {
    await expect(
      askIfInUse(() => Promise.resolve({ ok: true, sats: 0 }), request)
    ).resolves.toBeUndefined();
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
