// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { TokenOverview } from './token-overview';

/* HACK -- Cat21: the head of a token page, with and without a price. */

afterEach(cleanup);

describe('TokenOverview', () => {
  it('shows the amount alone while no price is known', () => {
    render(
      <TokenOverview
        icon={null}
        symbol="BTC"
        availableBalance={createMoney(12_345, 'BTC')}
        fiatBalance={undefined}
        hasFiatLine
      />
    );
    expect(screen.getByTestId('token-overview-amount').textContent).toBe('0.00012345 BTC');
    expect(screen.queryByTestId('token-overview-fiat-amount')).toBeNull();
  });

  it('keeps the height of the dollar line while no price is known, with nothing in it', () => {
    render(
      <TokenOverview
        icon={null}
        symbol="BTC"
        availableBalance={createMoney(12_345, 'BTC')}
        fiatBalance={undefined}
        hasFiatLine
      />
    );
    const space = screen.getByTestId('token-overview-fiat-space');
    expect(space.className).toContain('textStyle_label.01');
    expect(space.className).toContain('min-h_1lh');
    expect(space.textContent).toBe('');
    expect(space.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps no height where the asset has no value in dollars', () => {
    render(
      <TokenOverview
        icon={null}
        symbol="BTC"
        availableBalance={createMoney(12_345, 'BTC')}
        fiatBalance={undefined}
        hasFiatLine={false}
      />
    );
    expect(screen.queryByTestId('token-overview-fiat-space')).toBeNull();
    expect(screen.queryByTestId('token-overview-fiat-amount')).toBeNull();
  });

  it('shows the dollars below it once there is one', () => {
    render(
      <TokenOverview
        icon={null}
        symbol="BTC"
        availableBalance={createMoney(12_345, 'BTC')}
        fiatBalance={createMoney(731, 'USD')}
        hasFiatLine
      />
    );
    expect(screen.getByTestId('token-overview-fiat-amount').textContent).toBe('$7.31');
    expect(screen.queryByTestId('token-overview-fiat-space')).toBeNull();
  });
});
