import { sendingWorker } from '@tests/unit/sending-worker';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';
import type { UtxoTotals } from '@leather.io/services';

import type { HeldAs } from '@shared/cat21/spent-outpoints';

import { readAccountCoins } from './account-coins';

const service = vi.hoisted(() => ({ getAccountUtxos: vi.fn() }));
vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getUtxosService: () => service,
}));
/** Answers in place of the service worker while it is set. */
const instead = vi.hoisted((): { ask?(outpoints: string[]): Promise<unknown> } => ({}));
vi.mock('@shared/cat21/send-messages', async importOriginal => {
  const original = await importOriginal<typeof import('@shared/cat21/send-messages')>();
  return {
    ...original,
    askTouchedAmong: (...asked: Parameters<typeof original.askTouchedAmong>) =>
      instead.ask ? instead.ask(asked[1]) : original.askTouchedAmong(...asked),
  };
});

function coin(byte: string, value = 10_000): OwnedUtxo {
  return {
    txid: byte.repeat(32),
    vout: 0,
    value,
    address: 'bc1qpayment',
    path: `m/84'/0'/0'/0/0`,
    keyOrigin: `aabbccdd/84'/0'/0'/0/0`,
  };
}
function outpoint(byte: string) {
  return `${byte.repeat(32)}:0`;
}
function totals(changes: Partial<UtxoTotals> = {}): UtxoTotals {
  return {
    confirmed: [],
    inbound: [],
    outbound: [],
    protected: [],
    dust: [],
    unspendable: [],
    available: [],
    unchecked: [],
    ...changes,
  };
}
function noted(held: [string, HeldAs][], freed: string[] = []) {
  return vi.fn((_outpoints: string[]) =>
    Promise.resolve({ held: new Map(held), freed: new Set(freed) })
  );
}

const request = { account: { id: { fingerprint: 'aabbccdd', accountIndex: 0 } } };

/** The account's coins as a window reads them, with this answer of the service worker. */
function readWith(read: UtxoTotals, ask: ReturnType<typeof noted>) {
  service.getAccountUtxos.mockResolvedValue(read);
  instead.ask = ask;
  return readAccountCoins(request);
}

describe('the coins of an account', () => {
  afterEach(() => {
    instead.ask = undefined;
  });

  it('leave out the ones a transaction of this wallet holds, though the server lists them', async () => {
    const ask = noted([[outpoint('aa'), 'sent']]);
    const read = totals({ available: [coin('aa'), coin('bb')], protected: [coin('cc')] });
    const coins = await readWith(read, ask);
    expect(ask.mock.calls).toEqual([[[outpoint('aa'), outpoint('bb'), outpoint('cc')]]]);
    expect(coins.available).toEqual([coin('bb')]);
    expect(coins.outbound).toEqual([coin('aa')]);
    expect(coins.held).toBe('sent');
    expect(coins.heldCoins).toEqual([coin('aa')]);
  });

  it('leave out a held coin among the protected ones, which was no money to spend', async () => {
    const read = totals({
      available: [coin('bb')],
      protected: [coin('cc')],
      unchecked: [{ utxo: coin('cc'), cause: 'cat21-ord: HTTP 503' }],
    });
    const coins = await readWith(read, noted([[outpoint('cc'), 'sent']]));
    expect(coins.protected).toEqual([]);
    expect(coins.unchecked).toEqual([]);
    expect(coins.held).toBeNull();
  });

  it.each<[string, HeldAs[], HeldAs]>([
    ['one that is out and one that may be', ['unclear', 'sent'], 'sent'],
    ['ones that may be out', ['unclear', 'unclear'], 'unclear'],
  ])('tell what became of the transactions: %s', async (_label, [first, second], told) => {
    const read = totals({ available: [coin('aa'), coin('bb')] });
    const ask = noted([
      [outpoint('aa'), first],
      [outpoint('bb'), second],
    ]);
    expect((await readWith(read, ask)).held).toBe(told);
  });

  it('name a coin that came free again', async () => {
    const read = totals({ available: [coin('aa'), coin('bb')] });
    const { available, held } = await readWith(read, noted([], [outpoint('aa')]));
    expect(available).toEqual([{ ...coin('aa'), isFreedAgain: true }, coin('bb')]);
    expect(held).toBeNull();
  });

  it('are not known when the service worker cannot tell', async () => {
    const read = totals({ available: [coin('aa')] });
    const ask = vi.fn(() => Promise.reject(new Error('no answer')));
    await expect(readWith(read, ask)).rejects.toThrow('no answer');
  });

  it('need no question without a coin to spend', async () => {
    const ask = noted([]);
    expect(await readWith(totals(), ask)).toEqual({ ...totals(), held: null });
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('a window that reads the coins of an account', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gets none when the service worker cannot read what it noted', async () => {
    service.getAccountUtxos.mockResolvedValue(totals({ available: [coin('aa')] }));
    const worker = sendingWorker(() => Promise.reject(new Error('nothing is sent here')));
    vi.stubGlobal('chrome', { runtime: { connect: worker.connect } });
    expect((await readAccountCoins(request)).available).toEqual([coin('aa')]);
    worker.session.set('cat21:spent-coins', 'damaged');
    await expect(readAccountCoins(request)).rejects.toThrow(
      'The wallet could not check which coins are already spent. Try again in a moment. If this message stays, close the browser completely and open it again.'
    );
  });
});
