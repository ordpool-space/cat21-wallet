import { parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import type { CostLineModel } from '@app/features/cat21-confirmation/cat21-cost-line.model';

import { amountMissingReason, isAmountShown } from './amount-shown';
import type { DeclaredCat21Intent } from './declared-cat21-intent';

const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const catId = parseCatId('01'.repeat(32));
const names = { expectedCatIds: [catId], expectedInscriptionIds: [] };

const costLine: CostLineModel = {
  youPaySats: 306,
  vsize: 153,
  parts: [{ label: 'Network fee', sats: 306, testId: 'cat21-cost-part-fee' }],
  changeSats: 0,
  leftoverSats: null,
  paidFrom: { txid: 'aa'.repeat(32), vout: 0 },
  tip: null,
};

type Kind = DeclaredCat21Intent['kind'];
/** Every action of the window: a new kind does not compile without its row. */
const actions: { [K in Kind]: Extract<DeclaredCat21Intent, { kind: K }> } = {
  mint: { kind: 'mint', intent: { recipient: address, feeRate: 2 } },
  transfer: { kind: 'transfer', intent: { catId, recipient: address, feeRate: 2 } },
  place_bid: {
    kind: 'place_bid',
    intent: {
      ...names,
      catId,
      catNumber: 1,
      bidSats: 21_000,
      sellerPaymentAddress: address,
      feeRate: 2,
    },
  },
  create_ask: {
    kind: 'create_ask',
    intent: { ...names, catId, priceSats: 21_000, paymentAddress: address },
  },
  accept_bid: {
    kind: 'accept_bid',
    intent: {
      ...names,
      bidPsbt: 'cHNidP8=',
      expectedCatId: catId,
      expectedPriceSats: 21_000,
      expectedSellerUtxo: { txid: catId, vout: 0 },
    },
  },
};

const amounts: Record<Kind, Parameters<typeof isAmountShown>[1]> = {
  mint: { costLine },
  transfer: { costLine },
  place_bid: { costLine },
  create_ask: { costLine: null },
  accept_bid: { costLine: null },
};

describe('the amount of an action', () => {
  it.each(Object.values(actions))('$kind: shown with its own amount', action => {
    expect(isAmountShown(action, amounts[action.kind])).toBe(true);
  });

  it.each([actions.mint, actions.transfer, actions.place_bid])(
    '$kind: not shown without its cost line',
    action => {
      expect(isAmountShown(action, { costLine: null })).toBe(false);
      expect(amountMissingReason(action)).toBe(
        'What this costs could not be worked out, so it cannot be approved. Close the window and start again.'
      );
    }
  );

  it('names the tip of a mint, and an agent’s request, in their own words', () => {
    const { intent } = actions.mint;
    const tipped = { ...intent, tip: { address, value: 500 } };
    expect(amountMissingReason({ kind: 'mint', intent: tipped })).toMatch(/pays a tip/u);
    expect(
      amountMissingReason({ kind: 'mint', intent: { ...intent, mode: 'autonomous' } })
    ).toMatch(/within your spending limits/u);
  });
});
