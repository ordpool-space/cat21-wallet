// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AccountAddresses } from '@leather.io/models';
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
        quote: createBtcBalance(createMoney(1, 'USD')),
        unchecked,
      },
    };
  }
  return {
    useNativeSegwitBtcAccountBalance: () => balance(nativeSegwitUnchecked.current),
    useTaprootBtcAccountBalance: () => balance([]),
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
const told = vi.hoisted<string[]>(() => []);
vi.mock('@app/features/toasts/use-toast', () => ({
  useToast: () => ({
    success: (text: string) => void told.push(`success: ${text}`),
    error: (text: string) => void told.push(`error: ${text}`),
  }),
}));
// The loading and error pages, not reached here, import bundled images.
vi.mock('./token-details-error', () => ({ TokenDetailsError: () => null }));
vi.mock('./token-details-loading', () => ({ TokenDetailsLoading: () => null }));
vi.mock('./bitcoin-token-details.layout', () => ({
  BitcoinTokenDetailsLayout: ({
    activity: given,
    balances,
  }: {
    activity: unknown;
    balances: { title: string; unchecked: unknown; onPressAddress?(): void }[];
  }) => (
    <>
      <pre data-testid="activity-given">{JSON.stringify(given)}</pre>
      <pre data-testid="balances-given">
        {JSON.stringify(balances.map(({ title, unchecked }) => ({ title, unchecked })))}
      </pre>
      {balances.map(({ title, onPressAddress }) => (
        <button key={title} onClick={onPressAddress}>
          {title}
        </button>
      ))}
    </>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage(account: AccountAddresses = { id: { fingerprint: 'f', accountIndex: 0 } }) {
  render(
    <MemoryRouter>
      <BitcoinTokenDetails accountId={{ fingerprint: 'f', accountIndex: 0 }} account={account} />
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

describe('BitcoinTokenDetails: the copy of an address', () => {
  const segwit = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const taproot = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';

  it.each([
    { title: 'Native Segwit', address: segwit },
    { title: 'Taproot', address: taproot },
  ])('is called done only once the browser copied it: $title', async ({ title, address }) => {
    told.length = 0;
    activity.current = { data: [], isError: false, error: null };
    const copying = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const writeText = vi.fn((_: string) => copying[writeText.mock.calls.length - 1].promise);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    renderPage({
      id: { fingerprint: 'f', accountIndex: 0 },
      bitcoin: {
        nativeSegwitDescriptor: '',
        taprootDescriptor: '',
        zeroIndexNativeSegwitPayerAddress: segwit,
        zeroIndexTaprootPayerAddress: taproot,
      },
    });
    const button = screen.getByRole('button', { name: title });

    fireEvent.click(button);
    expect(told).toEqual([]);
    copying[0].reject(new DOMException('Write permission denied.', 'NotAllowedError'));
    await waitFor(() => expect(told).toHaveLength(1));
    expect(told).toEqual(['error: The address was not copied. Try again.']);

    fireEvent.click(button);
    copying[1].resolve();
    await waitFor(() => expect(told).toHaveLength(2));
    expect(told[1]).toBe('success: Address copied to clipboard');
    expect(writeText.mock.calls).toEqual([[address], [address]]);
  });
});
