// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import BigNumber from 'bignumber.js';
import { afterEach, describe, expect, it } from 'vitest';

import { currencyDecimalsMap } from '@leather.io/constants';
import { convertAmountToFractionalUnit, createMoney } from '@leather.io/utils';

import { Cat21CostLine } from './cat21-cost-line';
import { describeCostLine, fiatAtPrice } from './cat21-cost-line.model';

/* HACK -- Cat21: the cat21 confirm cost line shows sats alone when no BTC
   price is known (FAMILY_UX money format), never a zero fiat value. */

afterEach(cleanup);

const MINT = { recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', feeRate: 5 };

// A 10 000 sat coin with 8 500 back as change: 1 500 sat leave it.
const model = describeCostLine(MINT, {
  status: 'ready',
  assets: null,
  fundingUtxo: { txid: 'aa'.repeat(32), vout: 0, value: 10_000 },
  cause: null,
  picker: {
    candidates: [],
    recommended: null,
    recommendationStatus: 'auto',
    candidateFees: [],
    droppedSelection: null,
    recommendedUsable: true,
  },
  costs: { absorbedSubDustSats: null, vsize: 191, feeSats: 954, changeSats: 8_500, catSats: null },
});

function renderLine(fiat: (sats: number) => string | null) {
  if (model == null) throw new Error('expected a cost line');
  render(<Cat21CostLine model={model} fiat={fiat} onChangeCoin={() => undefined} />);
  return screen.getByTestId('cat21-cost-you-pay').textContent ?? '';
}

describe('Cat21CostLine', () => {
  it('shows sats alone, with no fiat value, when no BTC price is known', () => {
    const youPay = renderLine(fiatAtPrice(null));
    expect(youPay).toContain('1 500 sat');
    expect(youPay).not.toContain('$');
  });

  it('shows the fiat value beside the sats at a known price', () => {
    const price = createMoney(
      convertAmountToFractionalUnit(new BigNumber(65_000), currencyDecimalsMap.USD),
      'USD'
    );
    expect(renderLine(fiatAtPrice(price))).toContain('($0.98)');
  });
});
