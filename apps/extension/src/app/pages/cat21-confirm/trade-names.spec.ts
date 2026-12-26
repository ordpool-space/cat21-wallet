import { type NamedCoinContent, parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import type { Cat21RpcResult } from '@background/cat21/types';

import { tradeNamesFor } from './trade-names';

const CAT_ID = parseCatId('c1'.repeat(32));
const BONUS_CAT_ID = parseCatId('b2'.repeat(32));
/** An ord inscription (a real inscription id). */
const INSCRIPTION_ID = `${'d3'.repeat(32)}i0`;
const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const ASK = {
  kind: 'create_ask',
  intent: {
    catId: CAT_ID,
    priceSats: 50_000,
    paymentAddress: ADDR,
    expectedCatIds: [CAT_ID],
    expectedInscriptionIds: [],
  },
} satisfies Parameters<typeof tradeNamesFor>[0];

function gate(
  answer: { ok: true; names: NamedCoinContent } | { ok: false; result: Cat21RpcResult }
) {
  return { tradeNames: vi.fn(() => answer) };
}

describe('tradeNamesFor', () => {
  it('a mint or a transfer is no bid', () => {
    const service = gate({ ok: true, names: { catIds: [], inscriptionIds: [] } });
    expect(
      tradeNamesFor({ kind: 'mint', intent: { recipient: ADDR, feeRate: 5 } }, 'popup', service)
    ).toBeNull();
    expect(
      tradeNamesFor(
        { kind: 'transfer', intent: { catId: CAT_ID, recipient: ADDR, feeRate: 5 } },
        'mcp-nmh',
        service
      )
    ).toBeNull();
    expect(tradeNamesFor(null, 'popup', service)).toBeNull();
  });

  it('the popup’s own form names the chosen cat and what the dialog shows, without the gate', () => {
    const service = gate({
      ok: true,
      names: { catIds: [CAT_ID, BONUS_CAT_ID], inscriptionIds: [] },
    });
    expect(tradeNamesFor(ASK, 'popup', service)).toEqual({
      source: 'coin',
      chosenCatId: CAT_ID,
    });
    expect(service.tradeNames).not.toHaveBeenCalled();
  });

  it('an agent’s request is checked against the names the gate normalised', () => {
    const service = gate({
      ok: true,
      names: { catIds: [CAT_ID, BONUS_CAT_ID], inscriptionIds: [] },
    });
    expect(tradeNamesFor(ASK, 'mcp-nmh', service)).toEqual({
      source: 'request',
      names: { catIds: [CAT_ID, BONUS_CAT_ID], inscriptionIds: [] },
    });
    expect(service.tradeNames).toHaveBeenCalledWith(ASK);
  });

  it('names the gate refuses become the sentence the dialog shows before the click', () => {
    const service = gate({
      ok: false,
      result: {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: `expected-inscription-id-duplicate: ${INSCRIPTION_ID}`,
        },
      },
    });
    expect(tradeNamesFor(ASK, 'mcp-nmh', service)).toEqual({
      source: 'invalid',
      message: 'This request names the same inscription twice. Name each once, then start again.',
    });
  });

  it('a cat named twice becomes the sentence the dialog shows before the click', () => {
    const service = gate({
      ok: false,
      result: {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: `expected-cat-ids-duplicate: ${CAT_ID}`,
        },
      },
    });
    expect(tradeNamesFor(ASK, 'mcp-nmh', service)).toEqual({
      source: 'invalid',
      message: 'This request names the same cat twice. Name each once, then start again.',
    });
  });

  it('a gate refusal for another reason leaves the check to what the dialog shows; Approve answers it', () => {
    const service = gate({
      ok: false,
      result: {
        ok: false,
        value: { reason: 'intent-invariant-violated', detail: 'price-not-positive' },
      },
    });
    expect(tradeNamesFor(ASK, 'mcp-nmh', service)).toEqual({
      source: 'coin',
      chosenCatId: CAT_ID,
    });
  });

  it('an accept, also from the popup, is checked against the gate’s names, the ones execute checks', () => {
    const accept = {
      kind: 'accept_bid',
      intent: {
        bidPsbt: 'cHNidP8=',
        expectedCatId: CAT_ID,
        expectedPriceSats: 50_000,
        expectedSellerUtxo: { txid: 'fe'.repeat(32), vout: 0 },
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
      },
    } satisfies Parameters<typeof tradeNamesFor>[0];
    const service = gate({ ok: true, names: { catIds: [CAT_ID], inscriptionIds: [] } });
    expect(tradeNamesFor(accept, 'popup', service)).toEqual({
      source: 'request',
      names: { catIds: [CAT_ID], inscriptionIds: [] },
    });
    expect(service.tradeNames).toHaveBeenCalledWith(accept);
  });

  it('a cat id the gate refuses shows its sentence before the click', () => {
    const service = gate({
      ok: false,
      result: {
        ok: false,
        value: { reason: 'intent-invariant-violated', detail: 'cat-id-malformed: not-an-id' },
      },
    });
    expect(tradeNamesFor(ASK, 'mcp-nmh', service)).toEqual({
      source: 'invalid',
      message: 'This request is not well formed, so it was not carried out. Start it again.',
    });
  });
});
