// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BitcoinTokenDetails } from './bitcoin-token-details';

/* HACK -- Cat21: the BTC details page hands a failed activity read to the
   layout as unavailable, with its reason, never as an empty activity list.
   The activity query is mocked at its boundary (a react-query result); the
   balances, market info, toast and the layout are mocked as the page's
   collaborators, the layout printing the activity it was given. */

const activity = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});

vi.mock('@app/query/activity/activity.query', () => ({
  useActivityByAsset: () => activity.current,
}));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => {
  const balance = {
    state: 'success',
    value: {
      btc: createBtcBalance(createMoney(1_000, 'BTC')),
      quote: createBtcBalance(createMoney(1, 'USD')),
    },
  };
  return {
    useNativeSegwitBtcAccountBalance: () => balance,
    useTaprootBtcAccountBalance: () => balance,
  };
});
vi.mock('./hooks/use-token-market-info', () => ({
  useTokenMarketInfo: () => ({
    price: createMoney(100_000, 'USD'),
    changePercent: 1,
    descriptionText: '',
    isLoading: false,
    hasError: false,
  }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({ success: vi.fn() }) }));
// The loading and error pages, not reached here, import bundled images.
vi.mock('./token-details-error', () => ({ TokenDetailsError: () => null }));
vi.mock('./token-details-loading', () => ({ TokenDetailsLoading: () => null }));
vi.mock('./bitcoin-token-details.layout', () => ({
  BitcoinTokenDetailsLayout: ({ activity: given }: { activity: unknown }) => (
    <pre data-testid="activity-given">{JSON.stringify(given)}</pre>
  ),
}));

afterEach(cleanup);

function renderPage() {
  render(
    <MemoryRouter>
      <BitcoinTokenDetails
        accountId={{ fingerprint: 'f', accountIndex: 0 }}
        account={{ id: { fingerprint: 'f', accountIndex: 0 } }}
      />
    </MemoryRouter>
  );
}

describe('BitcoinTokenDetails activity', () => {
  it('hands a failed read on as unavailable, with its reason', () => {
    activity.current = { data: undefined, isError: true, error: new Error('activity: HTTP 503') };
    renderPage();
    expect(JSON.parse(screen.getByTestId('activity-given').textContent ?? '')).toEqual({
      unavailable: 'activity: HTTP 503',
    });
  });

  it('hands on the activity it read', () => {
    activity.current = { data: [{ key: 'a' }], isError: false, error: null };
    renderPage();
    expect(JSON.parse(screen.getByTestId('activity-given').textContent ?? '')).toEqual([
      { key: 'a' },
    ]);
  });

  it('hands on no activity while the first read runs', () => {
    activity.current = { data: undefined, isError: false, error: null };
    renderPage();
    expect(JSON.parse(screen.getByTestId('activity-given').textContent ?? '')).toEqual([]);
  });

  // Display only: what the last read returned stays until a read succeeds again.
  it('keeps the activity it read when a later read fails', () => {
    activity.current = {
      data: [{ key: 'a' }],
      isError: true,
      error: new Error('activity: HTTP 503'),
    };
    renderPage();
    expect(JSON.parse(screen.getByTestId('activity-given').textContent ?? '')).toEqual([
      { key: 'a' },
    ]);
  });
});

describe('BitcoinTokenDetails: an unchecked coin', () => {
  it.todo('the address type holding it reads "Unknown" with the reason, no number');
});
