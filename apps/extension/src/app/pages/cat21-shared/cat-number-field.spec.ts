import { describe, expect, it, vi } from 'vitest';

import { lookupCatIdByNumber, parseCatNumberField } from './cat-number-field';

const fetchCat21 = vi.fn();

vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getCat21OrdApiClient: () => ({ fetchCat21 }),
}));

const TXID = 'cd'.repeat(32);

describe('parseCatNumberField', () => {
  it.each([
    ['0', 0],
    [' 1385 ', 1385],
    ['1234567', 1234567],
  ])('reads %j as cat number %s', (raw, catNumber) => {
    expect(parseCatNumberField(raw)).toEqual({ ok: true, catNumber });
  });

  it('asks for the number when the field is empty', () => {
    expect(parseCatNumberField('  ')).toEqual({ ok: false, error: 'Enter the cat number' });
  });

  it.each(['#42', '42.5', '-1', 'abc', `${TXID}i0`, TXID])('refuses %j', raw => {
    expect(parseCatNumberField(raw)).toEqual({ ok: false, error: 'A cat number has digits only' });
  });
});

describe('lookupCatIdByNumber', () => {
  it('answers the cat id (the mint txid) of the numbered cat', async () => {
    fetchCat21.mockResolvedValue({ id: `${TXID}i0`, number: 7 });
    expect(await lookupCatIdByNumber(7)).toEqual({ ok: true, catId: TXID });
    expect(fetchCat21).toHaveBeenCalledWith('7', undefined);
  });

  it('says there is no such cat when cat21-ord answers 404', async () => {
    fetchCat21.mockImplementation(() =>
      Promise.reject(Object.assign(new Error('nf'), { response: { status: 404 } }))
    );
    expect(await lookupCatIdByNumber(999_999)).toEqual({
      ok: false,
      error: 'No cat with the number 999999',
    });
  });

  it.each([
    ['a server error', Object.assign(new Error('busy'), { response: { status: 503 } })],
    ['a network error', new Error('network down')],
  ])('says the lookup failed on %s, never that the cat is unknown', async (_name, err) => {
    fetchCat21.mockImplementation(() => Promise.reject(err));
    expect(await lookupCatIdByNumber(7)).toEqual({
      ok: false,
      error: 'The cat could not be looked up. Try again.',
    });
  });

  it('says the lookup failed when cat21-ord answers no cat key', async () => {
    fetchCat21.mockResolvedValue({ id: 'not-a-key', number: 7 });
    expect(await lookupCatIdByNumber(7)).toEqual({
      ok: false,
      error: 'The cat could not be looked up. Try again.',
    });
  });
});
