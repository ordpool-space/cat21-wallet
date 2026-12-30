import { parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { consentConfirmable } from './consent-confirmable';
import type { DeclaredCat21Intent } from './declared-cat21-intent';

/**
 * Which confirm dialogs show the asset confirmation box: a manual transfer
 * and a manual accept, whichever transport delivered them (the person's
 * click in the dialog is the confirmation). Autonomous requests and every
 * other action read the coin strictly and show no box.
 */

const CAT_ID = parseCatId('c1'.repeat(32));
const transfer = {
  catId: CAT_ID,
  recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
  feeRate: 5,
};
const accept = {
  bidPsbt: 'aabbcc',
  expectedCatId: CAT_ID,
  expectedCatIds: [CAT_ID],
  expectedInscriptionIds: [],
  expectedPriceSats: 21_000,
  expectedSellerUtxo: { txid: 'ab'.repeat(32), vout: 0 },
};

describe('consentConfirmable', () => {
  it.each<[string, DeclaredCat21Intent]>([
    ['a manual transfer', { kind: 'transfer', intent: { ...transfer, mode: 'manual' } }],
    ['a transfer without a mode (manual)', { kind: 'transfer', intent: transfer }],
    ['a manual accept', { kind: 'accept_bid', intent: { ...accept, mode: 'manual' } }],
  ])('shows the box on %s', (_label, declared) => {
    expect(consentConfirmable(declared)).toBe(true);
  });

  it.each<[string, DeclaredCat21Intent | null]>([
    ['an autonomous transfer', { kind: 'transfer', intent: { ...transfer, mode: 'autonomous' } }],
    ['an autonomous accept', { kind: 'accept_bid', intent: { ...accept, mode: 'autonomous' } }],
    [
      'a placed bid (the buyer)',
      {
        kind: 'place_bid',
        intent: {
          catId: CAT_ID,
          catNumber: 1,
          bidSats: 1_000,
          sellerPaymentAddress: transfer.recipient,
          feeRate: 5,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
        },
      },
    ],
    ['a mint', { kind: 'mint', intent: { recipient: transfer.recipient, feeRate: 5 } }],
    ['no request', null],
  ])('shows no box on %s', (_label, declared) => {
    expect(consentConfirmable(declared)).toBe(false);
  });
});
