// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
const nativeSegwitUnchecked = vi.hoisted(() => {
  const stub: { current: { cause: string }[] } = { current: [] };
  return stub;
});
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => {
  function balance(unchecked: { cause: string }[]) {
    return {
      state: 'success',
      value: {
        btc: createBtcBalance(createMoney(1_000, 'BTC')),
        quote: market.hasPrice ? createBtcBalance(createMoney(1, 'USD')) : null,
        unchecked,
      },
    };
  }
  return {
    useNativeSegwitBtcAccountBalance: () => balance(nativeSegwitUnchecked.current),
    useTaprootBtcAccountBalance: () => balance([]),
  };
});
const market = vi.hoisted(() => ({ hasPrice: true, hasDollarValue: true }));
vi.mock('@app/query/common/market-data/vendors/ordpool-market-data.query', () => ({
  useHasDollarValue: () => market.hasDollarValue,
}));
vi.mock('./hooks/use-token-market-info', () => ({
  useTokenMarketInfo: () => ({
    price: market.hasPrice ? createMoney(100_000, 'USD') : undefined,
    changePercent: market.hasPrice ? 1 : undefined,
    descriptionText: '',
    isLoading: !market.hasPrice,
    hasError: !market.hasPrice,
  }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({ success: vi.fn() }) }));
// The loading and error pages, not reached here, import bundled images.
vi.mock('./token-details-error', () => ({ TokenDetailsError: () => null }));
vi.mock('./token-details-loading', () => ({ TokenDetailsLoading: () => null }));
vi.mock('./bitcoin-token-details.layout', () => ({
  BitcoinTokenDetailsLayout: ({
    activity: given,
    balances,
    totalBalance,
    fiatBalance,
    price,
    hasPriceRows,
  }: {
    activity: { onRetry?(): void };
    balances: { title: string; unchecked: unknown }[];
    totalBalance: { amount: { toNumber(): number } };
    fiatBalance?: { amount: { toNumber(): number } };
    price?: unknown;
    hasPriceRows: boolean;
  }) => (
    <>
      <p data-testid="amounts-given">
        {JSON.stringify({
          sats: totalBalance.amount.toNumber(),
          cents: fiatBalance?.amount.toNumber() ?? null,
          hasPrice: Boolean(price),
          hasPriceRows,
        })}
      </p>
      <button data-testid="activity-retry" onClick={() => given.onRetry?.()} />
      <pre data-testid="activity-given">{JSON.stringify(given)}</pre>
      <pre data-testid="balances-given">
        {JSON.stringify(balances.map(({ title, unchecked }) => ({ title, unchecked })))}
      </pre>
    </>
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

  it('says that a first read waiting for the network was not read', () => {
    activity.current = { data: undefined, isError: false, isPaused: true, error: null };
    renderPage();
    expect(JSON.parse(screen.getByTestId('activity-given').textContent ?? '')).toEqual({
      unavailable: 'Your activity could not be read.',
    });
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
  it('hands each address type its own unchecked coins', () => {
    activity.current = { data: [], isError: false, error: null };
    nativeSegwitUnchecked.current = [{ cause: 'cat21-ord answered HTTP 503' }];
    renderPage();
    nativeSegwitUnchecked.current = [];
    expect(JSON.parse(screen.getByTestId('balances-given').textContent ?? '')).toEqual([
      { title: 'Native Segwit', unchecked: [{ cause: 'cat21-ord answered HTTP 503' }] },
      { title: 'Taproot', unchecked: [] },
    ]);
  });
});

describe('BitcoinTokenDetails and the price', () => {
  function amounts(): unknown {
    return JSON.parse(screen.getByTestId('amounts-given').textContent ?? '');
  }

  it('shows the page with its BTC and without dollars while no price is known', () => {
    activity.current = { data: [], isError: false, error: null };
    market.hasPrice = false;
    renderPage();
    market.hasPrice = true;
    expect(amounts()).toEqual({ sats: 2_000, cents: null, hasPrice: false, hasPriceRows: true });
  });

  it('adds the dollars of both address types once there is one', () => {
    activity.current = { data: [], isError: false, error: null };
    renderPage();
    expect(amounts()).toEqual({ sats: 2_000, cents: 2, hasPrice: true, hasPriceRows: true });
  });

  it('has no price rows where the coins have no value in dollars', () => {
    activity.current = { data: [], isError: false, error: null };
    market.hasPrice = false;
    market.hasDollarValue = false;
    renderPage();
    market.hasPrice = true;
    market.hasDollarValue = true;
    expect(amounts()).toEqual({ sats: 2_000, cents: null, hasPrice: false, hasPriceRows: false });
  });
});

describe('BitcoinTokenDetails: an activity that could not be read', () => {
  it('is unavailable also when the read before it found no entry, and can be read again', () => {
    const refetch = vi.fn();
    activity.current = { data: [], isError: true, error: new Error('txs: HTTP 503'), refetch };
    renderPage();
    expect(JSON.parse(screen.getByTestId('activity-given').textContent ?? '')).toEqual({
      unavailable: 'txs: HTTP 503',
    });
    fireEvent.click(screen.getByTestId('activity-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
