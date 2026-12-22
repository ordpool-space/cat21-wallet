import { afterEach, describe, expect, it, vi } from 'vitest';

import { readCoinSpend } from './outspend-read';

const TXID = 'a1'.repeat(32);
const API = 'https://api.example/api';
/**
 * electrs' answer for an output nothing spends, and for one a transaction spends.
 * cat21-network-reads-chain.spec.ts pins both against a real electrs.
 */
const UNSPENT = { spent: false };
const SPENT = { spent: true, txid: 'b1'.repeat(32), vin: 0, status: { confirmed: false } };

function answering(body: unknown, status = 200) {
  const fetched = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    )
  );
  vi.stubGlobal('fetch', fetched);
  return fetched;
}

afterEach(() => vi.unstubAllGlobals());

describe(readCoinSpend.name, () => {
  it('asks the network now, past any cache, and reads the named output', async () => {
    const fetched = answering([[SPENT, UNSPENT]]);
    expect(await readCoinSpend(API, `${TXID}:1`)).toBe('unspent');
    expect(await readCoinSpend(API, `${TXID}:0`)).toBe('unconfirmed');
    expect(fetched.mock.calls[0][0]).toBe(`${API}/txs/outspends?txids=${TXID}`);
    expect(fetched.mock.calls[0][1]).toMatchObject({ cache: 'no-store' });
  });

  it.each([
    [
      'in a block',
      {
        confirmed: true,
        block_height: 840_000,
        block_hash: 'c1'.repeat(32),
        block_time: 1_713_571_767,
      },
      'confirmed',
    ],
    ['in no block', { confirmed: false }, 'unconfirmed'],
    ['without a word on it', undefined, 'unconfirmed'],
  ])('a spend %s', async (_label, status, spend) => {
    answering([[{ ...SPENT, status }]]);
    expect(await readCoinSpend(API, `${TXID}:0`)).toBe(spend);
  });

  it.each([
    ['an unknown transaction', [[]], 0],
    ['an output past the last one', [[UNSPENT]], 1],
    ['an output past the last one, the others spent', [[SPENT, SPENT]], 2],
  ])('rejects on %s, which the network answers with 200', async (_label, body, vout) => {
    answering(body);
    await expect(readCoinSpend(API, `${TXID}:${vout}`)).rejects.toThrow(
      'outspends: the answer does not name the output'
    );
  });

  it.each([
    ['an answer for no transaction', [], 200],
    ['an answer for two', [[UNSPENT], [UNSPENT]], 200],
    ['another shape', [[{ spent: 'no' }]], 200],
    ['an error status', [[UNSPENT]], 503],
  ])('rejects on %s: it does not say unspent', async (_label, body, status) => {
    answering(body, status);
    await expect(readCoinSpend(API, `${TXID}:0`)).rejects.toThrow('outspends: ');
  });
});
