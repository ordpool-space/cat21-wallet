import { afterEach, describe, expect, it, vi } from 'vitest';

import { readIsConfirmed } from './esplora-descendant-port';

const txid = 'a'.repeat(64);
function answers(body: unknown, status = 200) {
  const fetchStub = vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  vi.stubGlobal('fetch', fetchStub);
  return fetchStub;
}

afterEach(() => vi.unstubAllGlobals());

describe('readIsConfirmed', () => {
  it.each([
    [true, { confirmed: true, block_height: 900_000 }],
    [false, { confirmed: false }],
  ])('reads %s from the status', async (confirmed, body) => {
    const fetchStub = answers(body);
    await expect(readIsConfirmed('https://esplora.test/api', txid)).resolves.toBe(confirmed);
    expect(fetchStub).toHaveBeenCalledWith(`https://esplora.test/api/tx/${txid}/status`);
  });

  it.each([
    ['an answer without a status', {}, 200],
    ['a failed read', { confirmed: true }, 503],
  ])('rejects on %s', async (_label, body, status) => {
    answers(body, status);
    await expect(readIsConfirmed('https://esplora.test/api', txid)).rejects.toThrow();
  });
});
