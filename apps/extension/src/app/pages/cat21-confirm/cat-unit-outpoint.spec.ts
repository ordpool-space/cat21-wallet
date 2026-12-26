import { describe, expect, it } from 'vitest';

import { catUnitOutpoint } from './cat-unit-outpoint';
import type { DeclaredCat21Intent } from './declared-cat21-intent';

const CAT_ID = '01'.repeat(32);
const RESOLVED = { txid: 'fe'.repeat(32), vout: 1, value: 546, scriptPubKey: new Uint8Array() };
const SELLER_UTXO = { txid: 'ab'.repeat(32), vout: 3 };
const ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

const resolves = { resolveCatUtxo: () => RESOLVED };

const transfer: DeclaredCat21Intent = {
  kind: 'transfer',
  intent: { catId: CAT_ID, recipient: ADDRESS, feeRate: 5 },
};
const buy: DeclaredCat21Intent = {
  kind: 'place_bid',
  intent: {
    catId: CAT_ID,
    expectedCatIds: [CAT_ID],
    expectedInscriptionIds: [],
    catNumber: 42,
    bidSats: 21_000,
    sellerPaymentAddress: ADDRESS,
    feeRate: 5,
  },
};
const accept: DeclaredCat21Intent = {
  kind: 'accept_bid',
  intent: {
    bidPsbt: 'cHNidP8=',
    expectedCatId: CAT_ID,
    expectedCatIds: [CAT_ID],
    expectedInscriptionIds: [],
    expectedPriceSats: 100_000,
    expectedSellerUtxo: SELLER_UTXO,
  },
};

describe('catUnitOutpoint', () => {
  it('reads the cat UTXO a transfer and a buy resolve from cat21-ord', () => {
    expect(catUnitOutpoint(transfer, resolves)).toBe(`${RESOLVED.txid}:1`);
    expect(catUnitOutpoint(buy, resolves)).toBe(`${RESOLVED.txid}:1`);
  });

  it('reads the seller UTXO an accept names, without a cat lookup', () => {
    const noLookup = {
      resolveCatUtxo: () => {
        throw new Error('an accept reads the seller UTXO from its intent');
      },
    };
    expect(catUnitOutpoint(accept, noLookup)).toBe(`${SELLER_UTXO.txid}:3`);
  });

  it('reads the cat UTXO an ask offers, resolved from cat21-ord', () => {
    const ask: DeclaredCat21Intent = {
      kind: 'create_ask',
      intent: {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        priceSats: 100_000,
        paymentAddress: ADDRESS,
      },
    };
    expect(catUnitOutpoint(ask, resolves)).toBe(`${RESOLVED.txid}:1`);
  });

  it('reads nothing for an action that involves no cat UTXO', () => {
    const mint: DeclaredCat21Intent = { kind: 'mint', intent: { recipient: ADDRESS, feeRate: 5 } };
    expect(catUnitOutpoint(mint, resolves)).toBeNull();
    expect(catUnitOutpoint(null, resolves)).toBeNull();
  });

  it('reads nothing for an autonomous intent: the execute runs the same check', () => {
    const autonomous: DeclaredCat21Intent = {
      kind: 'transfer',
      intent: { ...transfer.intent, mode: 'autonomous' },
    };
    expect(catUnitOutpoint(autonomous, resolves)).toBeNull();
  });

  it('reads nothing for a cat that cannot be resolved; the execute refuses it with its own reason', () => {
    const fails = {
      resolveCatUtxo: () => {
        throw new Error('cat-data-not-loaded');
      },
    };
    expect(catUnitOutpoint(transfer, fails)).toBeNull();
  });
});
