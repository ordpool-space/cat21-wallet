import { parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { bidSpendSats, mintSpendSats, spendSats, transferSpendSats } from './action-spend';

const OWN = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const OTHER = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';
const CAT_ID = parseCatId('01'.repeat(32));

/** A mint's postage. */
const POSTAGE = 546;
/** A network fee; the value only has to come through. */
const FEE = 705;

describe('what an action spends', () => {
  it.each([
    { to: OTHER, tipTo: undefined, paid: null, spend: POSTAGE },
    { to: OTHER, tipTo: undefined, paid: POSTAGE + FEE, spend: POSTAGE + FEE },
    { to: OWN, tipTo: undefined, paid: null, spend: 0 },
    { to: OWN, tipTo: undefined, paid: POSTAGE + FEE, spend: FEE },
    { to: OWN.toUpperCase(), tipTo: undefined, paid: POSTAGE + FEE, spend: FEE },
    { to: OTHER, tipTo: OTHER, paid: null, spend: POSTAGE + 1_000 },
    { to: OTHER, tipTo: OWN, paid: POSTAGE + 1_000 + FEE, spend: POSTAGE + FEE },
    { to: OWN, tipTo: OTHER, paid: POSTAGE + 1_000 + FEE, spend: 1_000 + FEE },
  ])('a mint to $to with a tip to $tipTo paying $paid: $spend', ({ to, tipTo, paid, spend }) => {
    const tip = tipTo ? { address: tipTo, value: 1_000 } : undefined;
    expect(mintSpendSats({ recipient: to, feeRate: 5, tip }, OWN, paid)).toBe(spend);
  });

  it.each([
    { to: OTHER, paid: null, spend: 3_000 },
    { to: OTHER, paid: FEE, spend: 3_000 + FEE },
    { to: OWN, paid: FEE, spend: FEE },
  ])('a transfer of a 3000-sat coin to $to paying $paid: $spend', ({ to, paid, spend }) => {
    const intent = { catId: CAT_ID, recipient: to, feeRate: 5 };
    expect(transferSpendSats(intent, 3_000, OWN, paid)).toBe(spend);
  });

  it.each([
    { seller: OTHER, catSats: 0, paid: null, spend: 21_000 },
    { seller: OTHER, catSats: 3_000, paid: 24_000 + FEE, spend: 24_000 + FEE },
    { seller: OWN, catSats: 3_000, paid: 24_000 + FEE, spend: FEE },
  ])('a bid of 21000 sats to $seller paying $paid: $spend', ({ seller, catSats, paid, spend }) => {
    const intent = {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      catNumber: 7,
      bidSats: 21_000,
      sellerPaymentAddress: seller,
      feeRate: 5,
    };
    expect(bidSpendSats(intent, catSats, OWN, paid)).toBe(spend);
  });

  it('an action that earns spends nothing', () => {
    expect(spendSats(546, [{ to: OWN, sats: 50_546 }], OWN)).toBe(0);
  });

  it('an account without a payment address gets nothing back', () => {
    expect(spendSats(546, [{ to: '', sats: 546 }], '')).toBe(546);
  });
});
