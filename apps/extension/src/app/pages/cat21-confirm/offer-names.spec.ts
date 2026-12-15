import { describe, expect, it, vi } from 'vitest';

import type { Cat21RpcResult } from '@background/cat21/types';

import { offerNamesFor } from './offer-names';

const CAT_ID = `${'c1'.repeat(32)}i0`;
const BONUS_CAT_ID = `${'b2'.repeat(32)}i0`;
const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const LISTING = {
  kind: 'create_offer',
  intent: {
    catId: CAT_ID,
    priceSats: 50_000,
    paymentAddress: ADDR,
    expectedInscriptionIds: [CAT_ID],
  },
} satisfies Parameters<typeof offerNamesFor>[0];

function gate(answer: { ok: true; names: string[] } | { ok: false; result: Cat21RpcResult }) {
  return { offerNames: vi.fn(() => answer) };
}

describe('offerNamesFor', () => {
  it('a mint or a transfer is no offer', () => {
    const service = gate({ ok: true, names: [] });
    expect(
      offerNamesFor({ kind: 'mint', intent: { recipient: ADDR, feeRate: 5 } }, 'popup', service)
    ).toBeNull();
    expect(
      offerNamesFor(
        { kind: 'transfer', intent: { catId: CAT_ID, recipient: ADDR, feeRate: 5 } },
        'mcp-nmh',
        service
      )
    ).toBeNull();
    expect(offerNamesFor(null, 'popup', service)).toBeNull();
  });

  it('the popup’s own form names the chosen cat and what the dialog shows, without the gate', () => {
    const service = gate({ ok: true, names: [CAT_ID, BONUS_CAT_ID] });
    expect(offerNamesFor(LISTING, 'popup', service)).toEqual({
      source: 'coin',
      chosenCatId: CAT_ID,
    });
    expect(service.offerNames).not.toHaveBeenCalled();
  });

  it('an agent’s request is checked against the names the gate normalised', () => {
    const service = gate({ ok: true, names: [CAT_ID, BONUS_CAT_ID] });
    expect(offerNamesFor(LISTING, 'mcp-nmh', service)).toEqual({
      source: 'request',
      names: [CAT_ID, BONUS_CAT_ID],
    });
    expect(service.offerNames).toHaveBeenCalledWith(LISTING);
  });

  it('names the gate refuses become the sentence the dialog shows before the click', () => {
    const service = gate({
      ok: false,
      result: {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: `expected-inscription-id-duplicate: ${CAT_ID}`,
        },
      },
    });
    expect(offerNamesFor(LISTING, 'mcp-nmh', service)).toEqual({
      source: 'invalid',
      message:
        'This request names the same cat or inscription twice. Name each once, then start again.',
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
    expect(offerNamesFor(LISTING, 'mcp-nmh', service)).toEqual({
      source: 'coin',
      chosenCatId: CAT_ID,
    });
  });

  it('an accept, also from the popup, is checked against the gate’s names, the ones execute checks', () => {
    const accept = {
      kind: 'accept_offer',
      intent: {
        offerPsbt: 'cHNidP8=',
        expectedCatId: CAT_ID,
        expectedPriceSats: 50_000,
        expectedSellerUtxo: { txid: 'fe'.repeat(32), vout: 0 },
        expectedInscriptionIds: [CAT_ID],
      },
    } satisfies Parameters<typeof offerNamesFor>[0];
    const service = gate({ ok: true, names: [CAT_ID] });
    expect(offerNamesFor(accept, 'popup', service)).toEqual({ source: 'request', names: [CAT_ID] });
    expect(service.offerNames).toHaveBeenCalledWith(accept);
  });

  it('a cat id the gate refuses shows its sentence before the click', () => {
    const service = gate({
      ok: false,
      result: {
        ok: false,
        value: { reason: 'intent-invariant-violated', detail: 'cat-id-malformed: not-an-id' },
      },
    });
    expect(offerNamesFor(LISTING, 'mcp-nmh', service)).toEqual({
      source: 'invalid',
      message: 'This request is not well formed, so it was not carried out. Start it again.',
    });
  });
});
