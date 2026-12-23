// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActivityView } from '@leather.io/features';
import { createMoney } from '@leather.io/utils';

import { TokenDetailsLayout } from './token-details.layout';

/* HACK -- Cat21: an activity read that failed says so, with its reason and
   without the account in the URL, instead of showing no activity; a 24h
   change that could not be read is "Unknown", not 0%. The actions row
   is mocked as the layout's collaborator. */

vi.mock('./components/token-details-actions', () => ({ TokenDetailsActionsRow: () => null }));
vi.mock('../activity-list/components/activity-item', () => ({
  ActivityItem: ({ item }: { item: { key: string } }) => (
    <p data-testid="activity-item">{item.key}</p>
  ),
}));

afterEach(cleanup);

/** An activity entry; the list item is mocked and reads only its key. */
function activityView(key: string): ActivityView {
  return {
    key,
    title: key,
    caption: '',
    statusLabel: null,
    balances: {},
    activityAvatar: 'fallback',
    statusIndicator: 'received',
  };
}

// The message of a failed activity read on the Leather API, built as
// `LeatherApiError` builds it, for the account descriptor the e2e lane uses.
const ACTIVITY_FAILURE =
  'Leather API (https://staging.api.leather.io/v1/transactions/bitcoin/descriptors/wpkh(xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8)?network=mainnet&page=1&pageSize=150): 503 Service Unavailable';

function renderLayout(props: Partial<React.ComponentProps<typeof TokenDetailsLayout>>) {
  render(
    <RadixTooltip.Provider>
      <MemoryRouter>
        <TokenDetailsLayout
          icon={null}
          title="Bitcoin"
          symbol="BTC"
          receivePath="/receive/btc"
          availableBalance={createMoney(0, 'BTC')}
          fiatBalance={createMoney(0, 'USD')}
          name="Bitcoin (BTC)"
          hasPriceRows
          changePercent={1.5}
          layer="Layer 1 (Bitcoin)"
          activity={[]}
          {...props}
        />
      </MemoryRouter>
    </RadixTooltip.Provider>
  );
}

describe('TokenDetailsLayout', () => {
  it('says the activity is unavailable, with the reason cut to the host', () => {
    const onRetry = vi.fn();
    renderLayout({ activity: { unavailable: ACTIVITY_FAILURE, onRetry } });
    const section = screen.getByTestId('token-details-activity-unavailable').textContent;
    expect(section).toContain('Activity unavailable');
    expect(section).toContain(
      'Reason: Leather API (https://staging.api.leather.io): 503 Service Unavailable'
    );
    expect(section).not.toContain('xpub');
    fireEvent.click(screen.getByTestId('token-details-activity-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('lists the activity it was given', () => {
    renderLayout({ activity: [activityView('a'), activityView('b')] });
    expect(screen.getAllByTestId('activity-item').map(item => item.textContent)).toEqual([
      'a',
      'b',
    ]);
  });

  it('shows no activity section for an account with no activity', () => {
    renderLayout({ activity: [] });
    expect(screen.queryByText('Activity')).toBeNull();
    expect(screen.queryByTestId('token-details-activity-unavailable')).toBeNull();
  });

  it('says the 24h change is unknown when it could not be read', () => {
    renderLayout({ changePercent: undefined });
    expect(screen.getByTestId('token-details-price-change').textContent).toContain('Unknown');
    expect(screen.getByTestId('token-details-price-change').textContent).not.toContain('0%');
  });

  it('says the price is unknown while there is none, and shows one it has', () => {
    renderLayout({ price: undefined });
    expect(screen.getByTestId('token-details-price').textContent).toContain('Unknown');
    cleanup();
    renderLayout({ price: createMoney(59_273_00, 'USD') });
    expect(screen.getByTestId('token-details-price').textContent).toContain('$59,273.00');
  });

  it('shows an unknown price and an unknown change in the same colour', () => {
    renderLayout({ price: undefined, changePercent: undefined });
    const unknown = screen.getAllByText('Unknown');
    expect(unknown).toHaveLength(2);
    for (const value of unknown) expect(value.className).toContain('c_ink.text-subdued');
  });

  it('keeps the dollar line of the amount while no price is known', () => {
    renderLayout({ price: undefined, fiatBalance: undefined });
    expect(screen.getByTestId('token-overview-fiat-space').textContent).toBe('');
  });

  it('has no price rows, and nothing unknown, where the coins have no value in dollars', () => {
    renderLayout({
      hasPriceRows: false,
      fiatBalance: undefined,
      price: undefined,
      changePercent: undefined,
    });
    expect(screen.queryByTestId('token-details-price')).toBeNull();
    expect(screen.queryByTestId('token-details-price-change')).toBeNull();
    expect(document.body.textContent).not.toContain('Unknown');
    expect(screen.queryByTestId('token-overview-fiat-space')).toBeNull();
    expect(screen.getByTestId('token-details-name').textContent).toContain('Bitcoin (BTC)');
  });

  it('shows a 24h change it read', () => {
    renderLayout({ changePercent: 1.5 });
    expect(screen.getByTestId('token-details-price-change').textContent).toContain('1.5');
  });
});
