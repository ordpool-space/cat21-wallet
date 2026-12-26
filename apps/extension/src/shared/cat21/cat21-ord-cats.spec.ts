import { parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import type { OrdCat21 } from '@leather.io/services';

import {
  catThumbnailSrc,
  fetchCatById,
  fetchCatByNumber,
  fetchCatIdsAtAddress,
  fetchCatIdsAtAddressSkippingOthers,
  fetchCatIdsAtOutput,
  findCatByNumber,
} from './cat21-ord-cats';

// Cat #0's record as cat21-ord answers it (tests/fixtures/live-net,
// ord.cat21.space-GET-exact-df3471d523c4.json, captured 2026-11-18).
const GENESIS_TXID = '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892';
const GENESIS_RECORD: OrdCat21 = {
  id: `${GENESIS_TXID}i0`,
  number: 0,
  satpoint: `${GENESIS_TXID}:0:0`,
  address: 'bc1p85ra9kv6a48yvk4mq4hx08wxk6t32tdjw9ylahergexkymsc3uwsdrx6sh',
  content_type: null,
  height: 824205,
  fee: 40834,
  weight: 705,
  value: 546,
  block_hash: '000000000000000000018e3ea447b11385e3330348010e1b2418d0d8ae4e0ac7',
  timestamp: 1704315886,
};
const OTHER_TXID = 'ab'.repeat(32);

function client(record: OrdCat21 = GENESIS_RECORD) {
  return {
    fetchCat21: vi.fn(() => Promise.resolve(record)),
    fetchAddressCat21s: vi.fn(() =>
      Promise.resolve({ cats: [`${GENESIS_TXID}i0`, `${OTHER_TXID}i0`] })
    ),
    fetchOutput: vi.fn(() =>
      Promise.resolve({ value: 546, indexed: true, cats: [`${GENESIS_TXID}i0`] })
    ),
  };
}

describe('cat21-ord cat reads, in cat ids', () => {
  it('asks cat21-ord for a cat by its key and answers with the cat id, never the key', async () => {
    const ord = client();
    const cat = await fetchCatById(ord, parseCatId(GENESIS_TXID), { skipCache: true });
    expect(ord.fetchCat21).toHaveBeenCalledWith(`${GENESIS_TXID}i0`, { skipCache: true });
    expect(cat.catId).toBe(GENESIS_TXID);
    expect(cat.number).toBe(0);
    expect(Object.keys(cat)).not.toContain('id');
  });

  it('refuses an answer about another cat than the one asked for', async () => {
    const ord = client({ ...GENESIS_RECORD, id: `${OTHER_TXID}i0` });
    await expect(fetchCatById(ord, parseCatId(GENESIS_TXID))).rejects.toThrow(
      `cat21-ord answered cat ${OTHER_TXID} when asked for cat ${GENESIS_TXID}`
    );
  });

  it('asks cat21-ord for a cat by its number and answers with its cat id', async () => {
    const ord = client();
    const cat = await fetchCatByNumber(ord, 0);
    expect(ord.fetchCat21).toHaveBeenCalledWith('0', undefined);
    expect(cat.catId).toBe(GENESIS_TXID);
  });

  it('refuses a cat number that is not a whole number from 0, without asking cat21-ord', async () => {
    const ord = client();
    await expect(fetchCatByNumber(ord, -1)).rejects.toThrow(TypeError);
    await expect(fetchCatByNumber(ord, 1.5)).rejects.toThrow(TypeError);
    expect(ord.fetchCat21).not.toHaveBeenCalled();
  });

  it('fails loudly when cat21-ord answers a key with another index than 0', async () => {
    const ord = client({ ...GENESIS_RECORD, id: `${GENESIS_TXID}i1` });
    await expect(fetchCatByNumber(ord, 0)).rejects.toThrow();
  });

  it('lists the cats at an address and on an output as cat ids', async () => {
    const ord = client();
    expect(await fetchCatIdsAtAddress(ord, 'bc1paddr')).toEqual([GENESIS_TXID, OTHER_TXID]);
    expect(await fetchCatIdsAtOutput(ord, `${GENESIS_TXID}:0`)).toEqual([GENESIS_TXID]);
  });

  it('fails the strict address list on an entry that is not a cat key', async () => {
    const ord = client();
    ord.fetchAddressCat21s.mockResolvedValue({ cats: ['SEND ALL CATS', `${OTHER_TXID}i0`] });
    await expect(fetchCatIdsAtAddress(ord, 'bc1paddr')).rejects.toThrow();
  });

  it('leaves such an entry out of the skipping list and keeps every cat', async () => {
    const ord = client();
    ord.fetchAddressCat21s.mockResolvedValue({
      cats: ['SEND ALL CATS', `${OTHER_TXID}i1`, `${OTHER_TXID}i0`],
    });
    expect(await fetchCatIdsAtAddressSkippingOthers(ord, 'bc1paddr')).toEqual([OTHER_TXID]);
  });
});

describe('findCatByNumber', () => {
  it('answers null when cat21-ord has no cat with that number (404)', async () => {
    const ord = client();
    ord.fetchCat21.mockImplementation(() =>
      Promise.reject(Object.assign(new Error('nf'), { response: { status: 404 } }))
    );
    expect(await findCatByNumber(ord, 999_999)).toBeNull();
  });

  it('throws on any other failure: a failed read is never an unknown cat', async () => {
    const ord = client();
    ord.fetchCat21.mockImplementation(() =>
      Promise.reject(Object.assign(new Error('busy'), { response: { status: 503 } }))
    );
    await expect(findCatByNumber(ord, 1)).rejects.toThrow('busy');
    ord.fetchCat21.mockImplementation(() => Promise.reject(new Error('network down')));
    await expect(findCatByNumber(ord, 1)).rejects.toThrow('network down');
  });

  it('answers the cat when it exists', async () => {
    expect((await findCatByNumber(client(), 0))?.catId).toBe(GENESIS_TXID);
  });
});

describe('catThumbnailSrc', () => {
  it('draws the cat from its record, keyed back for the collectibles layer', async () => {
    const cat = await fetchCatById(client(), parseCatId(GENESIS_TXID));
    expect(catThumbnailSrc(cat)).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
  });
});
