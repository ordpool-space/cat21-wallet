import BigNumber from 'bignumber.js';
import {
  type CandidateFeeRow,
  LEDGER_LABELS,
  formatFiatAmount,
  formatSatAmount,
} from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { currencyDecimalsMap } from '@leather.io/constants';
import { convertAmountToFractionalUnit, createMoney } from '@leather.io/utils';

import type { Cat21MintIntent, Cat21TransferIntent } from '@background/cat21/types';

import {
  approveLabelWithAmount,
  costLedger,
  costLineTipText,
  describeCostLine,
  describeProceedsLine,
  fiatAtPrice,
  formatCostAmount,
  proceedsLedger,
  tipHoldsApprove,
} from './cat21-cost-line.model';
import type { FundingPickerSource, FundingPreviewState } from './cat21-funding-notice.model';

const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const MINT: Cat21MintIntent = { recipient: ADDR, feeRate: 5 };
const TRANSFER: Cat21TransferIntent = {
  catId: '01'.repeat(32),
  recipient: ADDR,
  feeRate: 5,
};
const NO_PICKER: FundingPickerSource = {
  candidates: [],
  recommended: null,
  recommendationStatus: 'auto',
  candidateFees: [],
  droppedSelection: null,
  recommendedUsable: true,
};

function readyState(
  costs: {
    vsize: number | null;
    feeSats: number | null;
    changeSats: number | null;
    absorbedSubDustSats?: number | null;
  },
  value = 10_000,
  status: 'ready' | 'asset-notice' = 'ready',
  candidateFees: CandidateFeeRow[] = []
): FundingPreviewState {
  return {
    status,
    assets: null,
    fundingUtxo: { txid: 'aa'.repeat(32), vout: 0, value },
    cause: null,
    picker: { ...NO_PICKER, candidateFees },
    costs: { absorbedSubDustSats: null, ...costs, catSats: null },
  };
}

describe('describeCostLine', () => {
  it('names what leaves the coin, its parts and the change', () => {
    // 10 000 sat coin, 8 500 back as change: 1 500 leave it, 954 of them fee.
    expect(
      describeCostLine(MINT, readyState({ vsize: 191, feeSats: 954, changeSats: 8_500 }))
    ).toEqual({
      youPaySats: 1_500,
      vsize: 191,
      parts: [
        { label: LEDGER_LABELS.newAsset('cat'), sats: 546, testId: 'cat21-cost-part-cat' },
        { label: LEDGER_LABELS.networkFee, sats: 954, testId: 'cat21-cost-part-fee' },
      ],
      changeSats: 8_500,
      paidFrom: { txid: 'aa'.repeat(32), vout: 0 },
      tip: null,
      leftoverSats: null,
    });
  });

  it('names the tip as its own part', () => {
    // 2 000 leave the coin: the cat's 546, the 500 tip, the 954 fee.
    const tipped: Cat21MintIntent = { ...MINT, tip: { address: ADDR, value: 500 } };
    const line = describeCostLine(
      tipped,
      readyState({ vsize: 222, feeSats: 954, changeSats: 8_000 })
    );
    expect(line?.parts.map(part => [part.label, part.sats])).toEqual([
      [LEDGER_LABELS.newAsset('cat'), 546],
      ['Tip to bc1qw508…7kv8f3t4', 500],
      [LEDGER_LABELS.networkFee, 954],
    ]);
    // The line itself names the tip and where it goes, not only Details.
    expect(line?.tip).toEqual({ sats: 500, address: ADDR });
    // Where the tip goes: shortened in the label, in full on hover.
    expect(line?.parts.find(part => part.testId === 'cat21-cost-part-tip')?.title).toBe(ADDR);
  });

  it('names no tip part for a zero tip', () => {
    const zeroTip: Cat21MintIntent = { ...MINT, tip: { address: ADDR, value: 0 } };
    const line = describeCostLine(
      zeroTip,
      readyState({ vsize: 191, feeSats: 954, changeSats: 8_500 })
    );
    expect(line?.parts.map(part => part.testId)).toEqual([
      'cat21-cost-part-cat',
      'cat21-cost-part-fee',
    ]);
  });

  it('with no change output, everything that leaves the coin is the cat and the fee', () => {
    // A sub-dust remainder goes to the miners: the coin is spent whole.
    const line = describeCostLine(
      MINT,
      readyState({ vsize: 160, feeSats: 954, changeSats: 0 }, 1_500)
    );
    expect(line?.youPaySats).toBe(1_500);
    expect(line?.changeSats).toBe(0);
  });

  it('shows the line for an asset-notice preview too: that coin is the one spent', () => {
    const state = readyState(
      { vsize: 191, feeSats: 954, changeSats: 8_500 },
      10_000,
      'asset-notice'
    );
    expect(describeCostLine(MINT, state)?.youPaySats).toBe(1_500);
  });

  it('shows no line when a part would be zero', () => {
    expect(
      describeCostLine(TRANSFER, readyState({ vsize: 150, feeSats: 0, changeSats: 10_000 }))
    ).toBeNull();
  });

  it('shows no line when the parts do not add up to what leaves the coin', () => {
    // A transfer pays only the fee; 600 leaving the coin against a 500 fee is
    // a number the line will not show.
    expect(
      describeCostLine(TRANSFER, readyState({ vsize: 150, feeSats: 500, changeSats: 9_400 }))
    ).toBeNull();
  });

  it('shows no line without a simulated transaction', () => {
    expect(
      describeCostLine(MINT, readyState({ vsize: null, feeSats: null, changeSats: null }))
    ).toBeNull();
    expect(describeCostLine(MINT, { status: 'loading' })).toBeNull();
    expect(
      describeCostLine(undefined, readyState({ vsize: 1, feeSats: 1, changeSats: 1 }))
    ).toBeNull();
  });
});

/**
 * A BTC price in dollars as the wallet's price hook hands it over: a USD
 * `Money` in cents (`pullPriceDataFromAvailableResponses` converts to the
 * fractional unit before `createMoney`).
 */
function usdPrice(dollarsPerBtc: number) {
  return createMoney(
    convertAmountToFractionalUnit(new BigNumber(dollarsPerBtc), currencyDecimalsMap.USD),
    'USD'
  );
}

describe('fiatAtPrice', () => {
  it('formats the fiat value with the SDK formatter at the price in dollars, not cents', () => {
    expect(fiatAtPrice(usdPrice(65_000))(5_800)).toBe(
      formatFiatAmount(5_800, 65_000, { currency: 'USD' })
    );
    expect(fiatAtPrice(usdPrice(65_000))(5_800)).toBe('$3.77');
  });

  it('has no fiat without a price', () => {
    expect(fiatAtPrice(null)(5_800)).toBeNull();
  });

  it('has no fiat for a price that is not above zero', () => {
    expect(fiatAtPrice(usdPrice(0))(5_800)).toBeNull();
  });
});

describe('costLedger', () => {
  const line = describeCostLine(MINT, readyState({ vsize: 191, feeSats: 954, changeSats: 8_500 }));
  if (line == null) throw new Error('expected a cost line');

  it('has one row per part and the change, each with sat and fiat cells', () => {
    const ledger = costLedger(line, fiatAtPrice(usdPrice(65_000)));
    expect(ledger.showFiat).toBe(true);
    expect(ledger.rows).toEqual([
      {
        label: LEDGER_LABELS.newAsset('cat'),
        sat: formatSatAmount(546),
        fiat: formatFiatAmount(546, 65_000, { currency: 'USD' }),
        testId: 'cat21-cost-part-cat',
        title: undefined,
        sub: false,
      },
      {
        label: LEDGER_LABELS.networkFee,
        sat: formatSatAmount(954),
        fiat: formatFiatAmount(954, 65_000, { currency: 'USD' }),
        testId: 'cat21-cost-part-fee',
        title: undefined,
        sub: false,
      },
      {
        label: LEDGER_LABELS.change,
        sat: formatSatAmount(8_500),
        fiat: formatFiatAmount(8_500, 65_000, { currency: 'USD' }),
        testId: 'cat21-cost-part-change',
        title: undefined,
        sub: false,
      },
    ]);
  });

  it('drops the fiat column without a rate, so the sats end on the right edge', () => {
    const ledger = costLedger(line, fiatAtPrice(usdPrice(0)));
    expect(ledger.showFiat).toBe(false);
    expect(ledger.rows.map(row => [row.sat, row.fiat])).toEqual([
      [formatSatAmount(546), null],
      [formatSatAmount(954), null],
      [formatSatAmount(8_500), null],
    ]);
  });
});

describe('the leftover to the miners', () => {
  // A 1 500 sat coin pays the 546 sat cat and a 954 sat fee with no change
  // output; the simulation says how much of the fee goes to the miners beyond
  // the rate.
  function noChange(absorbedSubDustSats: number | null, candidateFees: CandidateFeeRow[] = []) {
    return readyState(
      { vsize: 160, feeSats: 954, changeSats: 0, absorbedSubDustSats },
      1_500,
      'ready',
      candidateFees
    );
  }

  it('names the leftover in place of the change, with the amount the SDK reports', () => {
    const line = describeCostLine(MINT, noChange(46));
    if (line == null) throw new Error('expected a cost line');
    expect(line.leftoverSats).toBe(46);
    const ledger = costLedger(line, fiatAtPrice(usdPrice(0)));
    expect(ledger.rows.map(row => [row.label, row.sat, row.testId])).toEqual([
      [LEDGER_LABELS.newAsset('cat'), formatSatAmount(546), 'cat21-cost-part-cat'],
      [LEDGER_LABELS.networkFee, formatSatAmount(954), 'cat21-cost-part-fee'],
      [LEDGER_LABELS.leftoverToMiners, formatSatAmount(46), 'cat21-cost-part-leftover'],
    ]);
    // The leftover is part of the fee: a sub-row under it, never a row of
    // its own that adds to the total; the main rows add up to "You pay".
    expect(ledger.rows.map(row => row.sub)).toEqual([false, false, true]);
    expect(line.parts.reduce((sum, part) => sum + part.sats, 0)).toBe(line.youPaySats);
  });

  it('shows neither change nor leftover when nothing is left over', () => {
    const line = describeCostLine(MINT, noChange(0));
    if (line == null) throw new Error('expected a cost line');
    expect(costLedger(line, fiatAtPrice(usdPrice(0))).rows.map(row => row.testId)).toEqual([
      'cat21-cost-part-cat',
      'cat21-cost-part-fee',
    ]);
  });

  it('takes the leftover from the simulation result, not from a coin list row', () => {
    // The picker's row for the same coin says something else; the
    // simulation of the coin actually spent decides.
    const row: CandidateFeeRow = {
      txid: 'aa'.repeat(32),
      vout: 0,
      finalFeeSats: 954,
      vsize: 160,
      absorbedSubDustSats: 99,
    };
    expect(describeCostLine(MINT, noChange(46, [row]))?.leftoverSats).toBe(46);
  });

  it('claims no leftover when the simulation reports none', () => {
    const line = describeCostLine(MINT, noChange(null));
    expect(line?.leftoverSats).toBeNull();
    if (line == null) throw new Error('expected a cost line');
    expect(costLedger(line, fiatAtPrice(usdPrice(0))).rows.map(row => row.testId)).toEqual([
      'cat21-cost-part-cat',
      'cat21-cost-part-fee',
    ]);
  });
});

describe('proceedsLedger', () => {
  const PROCEEDS = {
    totalSats: 50_000,
    rows: [
      { label: LEDGER_LABELS.price, sats: 50_000 },
      { label: LEDGER_LABELS.catSatsBack, sats: 546, back: true as const },
    ],
  };

  it("has the price, then the cat's sats back to the seller, with sat and fiat cells", () => {
    expect(proceedsLedger(PROCEEDS, fiatAtPrice(usdPrice(65_000)))).toEqual({
      showFiat: true,
      rows: [
        {
          label: LEDGER_LABELS.price,
          sat: formatSatAmount(50_000),
          fiat: formatFiatAmount(50_000, 65_000, { currency: 'USD' }),
          testId: 'cat21-proceeds-price',
          title: undefined,
          sub: false,
        },
        {
          label: LEDGER_LABELS.catSatsBack,
          sat: formatSatAmount(546),
          fiat: formatFiatAmount(546, 65_000, { currency: 'USD' }),
          testId: 'cat21-proceeds-cat-sats',
          title: undefined,
          sub: false,
        },
      ],
    });
  });

  it('drops the fiat column without a price', () => {
    expect(proceedsLedger(PROCEEDS, fiatAtPrice(usdPrice(0)))).toEqual({
      showFiat: false,
      rows: [
        {
          label: LEDGER_LABELS.price,
          sat: formatSatAmount(50_000),
          fiat: null,
          testId: 'cat21-proceeds-price',
          title: undefined,
          sub: false,
        },
        {
          label: LEDGER_LABELS.catSatsBack,
          sat: formatSatAmount(546),
          fiat: null,
          testId: 'cat21-proceeds-cat-sats',
          title: undefined,
          sub: false,
        },
      ],
    });
  });
});

describe('describeProceedsLine', () => {
  const CAT_ID = '01'.repeat(32);
  const ACCEPT = {
    bidPsbt: 'aabb',
    expectedCatId: CAT_ID,
    expectedCatIds: [CAT_ID],
    expectedInscriptionIds: [],
    expectedPriceSats: 21_000,
    expectedSellerUtxo: { txid: 'aa'.repeat(32), vout: 0 },
  };

  it('an ask gets the price the person sets, and the cat’s own coin back with it', () => {
    const ask = {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 50_000,
      paymentAddress: ADDR,
    };
    expect(describeProceedsLine(ask, 546, null)).toEqual({
      totalSats: 50_000,
      rows: [
        { label: LEDGER_LABELS.price, sats: 50_000 },
        { label: LEDGER_LABELS.catSatsBack, sats: 546, back: true },
      ],
    });
    // No line while the coin's value is unknown: no number is guessed.
    expect(describeProceedsLine(ask, null, null)).toBeNull();
  });

  it('an accept gets what the bid pays, and the seller input the bid names', () => {
    // The bid pays 21 500 against a 21 000 floor, and its seller input holds
    // 546; the cat index's 9 000 for the cat is not what this bid pays back.
    expect(
      describeProceedsLine(ACCEPT, 9_000, { pricePaidSats: 21_500, sellerInputValueSats: 546 })
    ).toEqual({
      totalSats: 21_500,
      rows: [
        { label: LEDGER_LABELS.price, sats: 21_500 },
        { label: LEDGER_LABELS.catSatsBack, sats: 546, back: true },
      ],
    });
    // A bid acceptBid would refuse (or not read yet) has no line.
    expect(describeProceedsLine(ACCEPT, 9_000, null)).toBeNull();
  });

  it('has no line for an action the person pays for', () => {
    expect(describeProceedsLine(MINT, null, null)).toBeNull();
    expect(
      describeProceedsLine(TRANSFER, 546, { pricePaidSats: 1_000, sellerInputValueSats: 546 })
    ).toBeNull();
  });
});

describe('formatCostAmount', () => {
  it('adds the fiat value in brackets, and shows sats alone without a price', () => {
    expect(formatCostAmount(1_500, '$0.89')).toBe('1\u00A0500\u00A0sats ($0.89)');
    expect(formatCostAmount(1_500, null)).toBe('1\u00A0500\u00A0sats');
  });
});

describe('sat amounts come from the SDK formatter', () => {
  it('formats every amount the cost line and the button show with formatSatAmount', () => {
    expect(formatCostAmount(3_916, null)).toBe(formatSatAmount(3_916));
    expect(formatCostAmount(546, '$0.33')).toBe(`${formatSatAmount(546)} ($0.33)`);
    expect(costLineTipText({ sats: 500, address: ADDR })).toBe(
      `, incl. ${formatSatAmount(500)} tip to bc1qw508…7kv8f3t4`
    );
  });
});

describe('approveLabelWithAmount', () => {
  const line = {
    youPaySats: 1_311,
    vsize: 153,
    parts: [],
    changeSats: 0,
    leftoverSats: null,
    paidFrom: { txid: 'aa', vout: 0 },
    tip: null,
  };
  const CAT_ID = '01'.repeat(32);

  it('names the action and what the person pays', () => {
    expect(approveLabelWithAmount(MINT, line, null)).toBe('Mint for 1\u00A0311\u00A0sats');
    expect(approveLabelWithAmount(TRANSFER, line, null)).toBe('Send cat for 1\u00A0311\u00A0sats');
    const bid = {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      catNumber: 7,
      bidSats: 50_000,
      sellerPaymentAddress: ADDR,
      feeRate: 5,
    };
    expect(approveLabelWithAmount(bid, line, null)).toBe('Place bid for 1\u00A0311\u00A0sats');
  });

  it('names the action and what the person receives', () => {
    const ask = {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 50_000,
      paymentAddress: ADDR,
    };
    const listed = { totalSats: 50_000, rows: [] };
    expect(approveLabelWithAmount(ask, null, listed)).toBe('List for 50\u00A0000\u00A0sats');
    const accept = {
      bidPsbt: 'aabb',
      expectedCatId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      expectedPriceSats: 21_000,
      expectedSellerUtxo: { txid: 'aa'.repeat(32), vout: 0 },
    };
    expect(approveLabelWithAmount(accept, null, { totalSats: 21_500, rows: [] })).toBe(
      'Accept for 21\u00A0500\u00A0sats'
    );
  });

  it('has no label while the amount is unknown', () => {
    expect(approveLabelWithAmount(MINT, null, null)).toBeNull();
    expect(approveLabelWithAmount(undefined, line, null)).toBeNull();
  });
});

describe('the tip in the line and the Approve hold', () => {
  it('names the tip and its shortened address in the line', () => {
    expect(costLineTipText({ sats: 500, address: ADDR })).toBe(
      ', incl. 500\u00A0sats tip to bc1qw508…7kv8f3t4'
    );
  });

  it('holds Approve for a tipped mint without a cost line, and only then', () => {
    const tipped: Cat21MintIntent = { ...MINT, tip: { address: ADDR, value: 500 } };
    const line = describeCostLine(
      tipped,
      readyState({ vsize: 222, feeSats: 954, changeSats: 8_000 })
    );
    expect(line).not.toBeNull();
    expect(tipHoldsApprove(tipped, null)).toBe(true);
    expect(tipHoldsApprove(tipped, line)).toBe(false);
    expect(tipHoldsApprove(MINT, null)).toBe(false);
    expect(tipHoldsApprove({ ...MINT, tip: { address: ADDR, value: 0 } }, null)).toBe(false);
    expect(tipHoldsApprove(TRANSFER, null)).toBe(false);
  });
});
