import * as btc from '@scure/btc-signer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { signedTransaction } from './original-transaction.fixtures';
import { fetchTransactionHex, readOriginalTransaction } from './read-original';

const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
function paying(value: number) {
  return signedTransaction({
    inputs: [{ txid: 'a1'.repeat(32), vout: 1, value: 40_000 }],
    outputs: [{ address: RECIPIENT, value }],
  });
}
const waiting = paying(20_000);
const another = paying(20_001);

const notRead = {
  status: 'refused',
  reason: 'transaction-not-read',
  message:
    'The fee cannot be raised right now, because the transaction could not be read. Try again in a moment.',
};

function read(kept: () => Promise<string | null>, server = () => Promise.resolve(waiting.rawTx)) {
  const readFromServer = vi.fn(server);
  const reading = readOriginalTransaction({
    txid: waiting.txid,
    network: btc.NETWORK,
    readKept: kept,
    readFromServer,
  });
  return { reading, readFromServer };
}

describe('the bytes of a waiting transaction', () => {
  it('are the ones the wallet kept, and no server is asked then', async () => {
    const { reading, readFromServer } = read(() => Promise.resolve(waiting.rawTx));
    expect(await reading).toMatchObject({
      status: 'read',
      source: 'kept',
      original: { txid: waiting.txid },
    });
    expect(readFromServer).not.toHaveBeenCalled();
  });

  it('are read from the server when the wallet has no copy', async () => {
    const { reading } = read(() => Promise.resolve(null));
    expect(await reading).toMatchObject({
      status: 'read',
      source: 'server',
      original: { txid: waiting.txid },
    });
  });

  it.each([
    ['does not know whether it has one', () => Promise.reject(new Error('no answer'))],
    ['has the bytes of another one', () => Promise.resolve(another.rawTx)],
    ['has bytes that are none', () => Promise.resolve('0200')],
  ])('are not taken from the server when the wallet %s', async (_label, kept) => {
    const { reading, readFromServer } = read(kept);
    expect(await reading).toEqual(notRead);
    expect(readFromServer).not.toHaveBeenCalled();
  });

  it('are refused when the server answers with another transaction', async () => {
    const { reading } = read(
      () => Promise.resolve(null),
      () => Promise.resolve(another.rawTx)
    );
    expect(await reading).toEqual({
      status: 'refused',
      reason: 'transaction-differs',
      message:
        'The fee cannot be raised, because the server answered with a different transaction.',
    });
  });

  it.each([
    ['does not answer', () => Promise.reject(new Error('HTTP 503'))],
    ['answers with something else', () => Promise.resolve('<html>')],
    ['answers with more than a transaction', () => Promise.resolve('00'.repeat(400_001))],
  ])('are not read while the server %s', async (_label, server) => {
    expect(await read(() => Promise.resolve(null), server).reading).toEqual(notRead);
  });
});

describe('the read from the server', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for the bytes, past every cache, and ends with the screen', async () => {
    const fetched = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(new Response(`${waiting.rawTx}\n`))
    );
    vi.stubGlobal('fetch', fetched);
    const screen = new AbortController();
    expect(
      await fetchTransactionHex('https://esplora.test/api/', waiting.txid, screen.signal)
    ).toBe(waiting.rawTx);
    const [url, { cache, signal }] = fetched.mock.calls[0];
    expect([url, cache]).toEqual([`https://esplora.test/api/tx/${waiting.txid}/hex`, 'no-store']);
    expect(signal?.aborted).toBe(false);
    screen.abort();
    expect(signal?.aborted).toBe(true);
  });

  it('is no answer for a status that says so', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('not found', { status: 404 })));
    await expect(
      fetchTransactionHex('https://esplora.test/api', waiting.txid, new AbortController().signal)
    ).rejects.toThrow('HTTP 404');
  });
});
