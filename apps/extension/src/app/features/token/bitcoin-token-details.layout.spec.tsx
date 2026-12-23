// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { BitcoinTokenDetailsLayout } from './bitcoin-token-details.layout';

/* HACK -- Cat21: the BTC details per address type. An address type holding a
   coin the cat probe could not check reads "Unknown" with why, never a
   number. The page layout around the rows is mocked to render the rows it is
   given; "Try again" reads the balances again through the query client, the
   boundary mocked here. */

vi.mock('./token-details.layout', () => ({
  TokenDetailsLayout: ({ balancesContent }: { balancesContent: ReactNode }) => (
    <div>{balancesContent}</div>
  ),
}));
const retry = vi.hoisted(() => vi.fn());
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry }),
}));

afterEach(cleanup);

function entry(title: string, unchecked: { cause: string }[], isPriced = true) {
  return {
    title,
    btcBalance: createMoney(12_345, 'BTC'),
    fiatBalance: isPriced ? createMoney(731, 'USD') : undefined,
    unchecked,
  };
}

function renderLayout(balances: ReturnType<typeof entry>[]) {
  render(
    <BitcoinTokenDetailsLayout
      icon={null}
      totalBalance={createMoney(12_345, 'BTC')}
      fiatBalance={createMoney(731, 'USD')}
      hasPriceRows
      price={createMoney(100_000_00, 'USD')}
      changePercent={undefined}
      descriptionText=""
      balances={balances}
      activity={[]}
    />
  );
}

describe('BitcoinTokenDetailsLayout: an unchecked coin', () => {
  it('the address type holding it reads "Unknown" with the reason, no number', () => {
    renderLayout([
      entry('Native Segwit', [{ cause: 'cat21-ord answered HTTP 503' }]),
      entry('Taproot', []),
    ]);
    expect(screen.getByTestId('btc-details-unchecked-Native Segwit').textContent).toBe('Unknown');
    expect(screen.getByTestId('btc-details-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    // Only the taproot row shows a fiat amount.
    expect(screen.getAllByText('$7.31')).toHaveLength(1);
    // The taproot row, with no unchecked coin, keeps its amount.
    expect(screen.queryByTestId('btc-details-unchecked-Taproot')).toBeNull();
    expect(screen.getAllByText(/0\.00012345/u)).toHaveLength(1);
    fireEvent.click(screen.getByTestId('btc-details-unchecked-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('shows the amounts and no "Try again" when every coin was checked', () => {
    renderLayout([entry('Native Segwit', []), entry('Taproot', [])]);
    expect(screen.getAllByText(/0\.00012345/u)).toHaveLength(2);
    expect(screen.getAllByText('$7.31')).toHaveLength(2);
    expect(screen.queryByTestId('btc-details-unchecked-retry')).toBeNull();
  });
});

describe('BitcoinTokenDetailsLayout without a price', () => {
  it('shows each address type’s BTC and no dollars', () => {
    renderLayout([entry('Native Segwit', [], false), entry('Taproot', [], false)]);
    expect(screen.getAllByText(/0\.00012345/u)).toHaveLength(2);
    expect(document.body.textContent).not.toContain('$');
  });
});
