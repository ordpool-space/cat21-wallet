import { describe, expect, it } from 'vitest';

import type {
  Cat21AcceptBidIntent,
  Cat21CreateAskIntent,
  Cat21MintIntent,
  Cat21TransferIntent,
} from '@background/cat21/types';

import { extractCatIdHint } from './extract-cat-id-hint';

/** A cat id: the cat's mint txid. */
const CAT_ID = 'c1'.repeat(32);

const mint: Cat21MintIntent = {
  recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  feeRate: 7,
};
const transfer: Cat21TransferIntent = {
  catId: CAT_ID,
  recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  feeRate: 7,
};
const createAsk: Cat21CreateAskIntent = {
  catId: CAT_ID,
  expectedCatIds: [CAT_ID],
  expectedInscriptionIds: [],
  priceSats: 21000,
  paymentAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
};
const acceptBid: Cat21AcceptBidIntent = {
  bidPsbt: 'deadbeef',
  expectedCatId: CAT_ID,
  expectedCatIds: [CAT_ID],
  expectedInscriptionIds: [],
  expectedPriceSats: 21000,
  expectedSellerUtxo: { txid: 'a'.repeat(64), vout: 0 },
};

describe('extractCatIdHint', () => {
  it('returns the catId for a transfer intent', () => {
    expect(extractCatIdHint(transfer)).toBe(CAT_ID);
  });

  it('returns the catId for a create-ask intent', () => {
    expect(extractCatIdHint(createAsk)).toBe(CAT_ID);
  });

  it('returns the expectedCatId for an accept-bid intent (different field name)', () => {
    expect(extractCatIdHint(acceptBid)).toBe(CAT_ID);
  });

  it('returns the cat id in lower-case hex for an id given in upper case', () => {
    expect(extractCatIdHint({ ...transfer, catId: CAT_ID.toUpperCase() })).toBe(CAT_ID);
  });

  it('returns undefined for a value that is not a cat id, so no cat21-ord read fires', () => {
    // cat21-ord's own key `<txid>i0` is not a cat id; the SDK gate refuses it
    // with its own reason.
    expect(extractCatIdHint({ ...transfer, catId: `${CAT_ID}i0` })).toBeUndefined();
    expect(extractCatIdHint({ ...acceptBid, expectedCatId: 'cat-tx0i0' })).toBeUndefined();
  });

  it('returns undefined for a mint intent (no cat exists yet)', () => {
    // Pinning this enforces the contract: useCat21RpcDeps skips the
    // cat21-ord pre-fetch when no hint is present, so a mint popup
    // never tries to look up a cat that hasn't been minted.
    expect(extractCatIdHint(mint)).toBeUndefined();
  });

  it('returns undefined when the intent is undefined (caller passed `location.state` with no intent)', () => {
    expect(extractCatIdHint(undefined)).toBeUndefined();
  });
});
