// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { afterEach, describe, expect, it } from 'vitest';

import { FeesListItem } from './fees-list-item';

/* HACK -- Cat21: a fee option of the BTC send fee list shows its rate at most
   two decimals, rounded half up (SDK `roundFeeRate`). */

afterEach(cleanup);

describe('FeesListItem', () => {
  it.each([
    [0.373, '$0.12 | 0.37 sats/vB | 100 sats'],
    [2.795, '$0.12 | 2.8 sats/vB | 100 sats'],
  ])('shows the rate %s as %s', (feeRate, text) => {
    render(
      <FeesListItem
        arrivesIn="~30 min"
        feeAmount="100 sats"
        feeFiatValue="$0.12"
        feeRate={feeRate}
        feeType="Standard"
        onClick={() => undefined}
      />
    );
    expect(screen.getByTestId(SharedComponentsSelectors.FeesListItemFeeValue).textContent).toBe(
      text
    );
  });

  // HACK -- Cat21: no fiat segment, and no bar before it, without a price.
  it('shows rate and amount alone when no price is known', () => {
    render(
      <FeesListItem
        arrivesIn="~30 min"
        feeAmount="100 sats"
        feeFiatValue=""
        feeRate={0.373}
        feeType="Standard"
        onClick={() => undefined}
      />
    );
    expect(screen.getByTestId(SharedComponentsSelectors.FeesListItemFeeValue).textContent).toBe(
      '0.37 sats/vB | 100 sats'
    );
  });
});
