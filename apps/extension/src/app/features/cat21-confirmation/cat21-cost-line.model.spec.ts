import { describe, expect, it } from 'vitest';

import type { Cat21MintIntent, Cat21TransferIntent } from '@background/cat21/types';

import { describeCostLine, formatCostAmount, formatCostSats } from './cat21-cost-line.model';
import type { FundingPreviewState } from './cat21-funding-notice.model';

const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const MINT: Cat21MintIntent = { recipient: ADDR, feeRate: 5 };
const TRANSFER: Cat21TransferIntent = {
  catId: `${'01'.repeat(32)}i0`,
  recipient: ADDR,
  feeRate: 5,
};
const NO_PICKER = { candidates: [], recommended: null, candidateFees: [], droppedSelection: null };

function readyState(
  costs: { vsize: number | null; feeSats: number | null; changeSats: number | null },
  value = 10_000,
  status: 'ready' | 'asset-notice' = 'ready'
): FundingPreviewState {
  return {
    status,
    assets: null,
    fundingUtxo: { txid: 'aa'.repeat(32), vout: 0, value },
    cause: null,
    picker: NO_PICKER,
    costs: { ...costs, catSats: null },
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
        { label: 'Sats the new cat lives on', sats: 546, testId: 'cat21-cost-part-cat' },
        { label: 'Network fee', sats: 954, testId: 'cat21-cost-part-fee' },
      ],
      changeSats: 8_500,
      paidFrom: { txid: 'aa'.repeat(32), vout: 0 },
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
      ['Sats the new cat lives on', 546],
      ['Tip', 500],
      ['Network fee', 954],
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

describe('formatCostAmount', () => {
  it('adds the fiat value in brackets, and shows sats alone without a price', () => {
    expect(formatCostAmount(1_500, '$0.89')).toBe('1 500 sat ($0.89)');
    expect(formatCostAmount(1_500, null)).toBe('1 500 sat');
  });
});

describe('formatCostSats', () => {
  it('groups thousands with a space and names the unit', () => {
    expect(formatCostSats(3_916)).toBe('3 916 sat');
    expect(formatCostSats(546)).toBe('546 sat');
  });
});
