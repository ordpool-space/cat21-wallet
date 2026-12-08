// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { FeeRateItemLayout } from './fee-rate-item.layout';

/**
 * The fee rate of a fee option as the fee list shows it: at most two
 * decimals, rounded half up (SDK `roundFeeRate`), whatever fraction the
 * precise fee endpoint sent.
 */

const marketData = createMarketData(createMarketPair('BTC', 'USD'), createMoney(60_000, 'USD'));

afterEach(cleanup);

describe('FeeRateItemLayout', () => {
  it.each([
    [0.373, '0.37 sats/vB'],
    [2.795, '2.8 sats/vB'],
    [5, '5 sats/vB'],
  ])('shows the rate %s as %s', (feeRate, text) => {
    render(
      <FeeRateItemLayout
        fee={{ priority: 'slow', feeRate, txFee: createMoney(500, 'BTC'), time: '' }}
        marketData={marketData}
      />
    );
    expect(screen.getByText(content => content.startsWith(`${text} | `))).toBeTruthy();
  });

  it('keeps a fee without a rate as upstream shows it', () => {
    render(
      <FeeRateItemLayout
        fee={{ priority: 'custom', txFee: createMoney(500, 'BTC'), time: '' }}
        marketData={marketData}
      />
    );
    expect(screen.getByText(content => content.startsWith('undefined sats/vB | '))).toBeTruthy();
  });
});
