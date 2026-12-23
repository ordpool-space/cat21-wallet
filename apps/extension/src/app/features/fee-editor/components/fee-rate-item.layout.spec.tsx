// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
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

function shownRate() {
  return screen.getByTestId(SharedComponentsSelectors.FeeRateItemRate).textContent;
}
/** The rate with the value of the fee behind it, every kind of space as a plain one. */
function caption() {
  const rate = screen.getByTestId(SharedComponentsSelectors.FeeRateItemRate);
  return rate.parentElement?.textContent?.replace(/\s/gu, ' ');
}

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
    expect(shownRate()).toBe(text);
    expect(caption()).toBe(`${text} | < $0.01`);
  });

  it('keeps a fee without a rate as upstream shows it', () => {
    render(
      <FeeRateItemLayout
        fee={{ priority: 'custom', txFee: createMoney(500, 'BTC'), time: '' }}
        marketData={marketData}
      />
    );
    expect(shownRate()).toBe('undefined sats/vB');
    expect(caption()).toBe('undefined sats/vB | < $0.01');
  });

  // HACK -- Cat21: no fiat segment, and no bar before it, without a price.
  it('shows the rate alone when no price is known', () => {
    render(
      <FeeRateItemLayout
        fee={{ priority: 'slow', feeRate: 0.373, txFee: createMoney(500, 'BTC'), time: '' }}
        marketData={null}
      />
    );
    expect(caption()).toBe('0.37 sats/vB');
    expect(screen.queryByText(content => content.includes('$'))).toBeNull();
  });
});
