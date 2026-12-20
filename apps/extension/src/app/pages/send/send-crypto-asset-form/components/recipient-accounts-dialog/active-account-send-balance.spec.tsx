// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import type { PlainSendCoins } from '@app/features/plain-send-coins/plain-send-coins.types';
import type { CurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
import type { CoinSetState } from '@app/query/bitcoin/utxos/utxos.hooks';

import {
  ActiveSendBalanceLabel,
  ActiveSendBalanceNoticeLayout,
  activeSendBalanceView,
} from './active-account-send-balance';

/* HACK -- Cat21: in the recipient list the active account shows what the send
   form it opens from shows. The balance, coin set and plain-send coins are
   given in the shapes their hooks return; the services the plain-send
   module names are mocked as its boundary. */

vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
// The private-mode text needs the store; it shows its children when private mode is off.
vi.mock('@app/components/privacy/private-text', () => ({
  PrivateText: ({ children }: { children: ReactNode }) => children,
}));
// The hooks the module reads load the signing libraries, which jsdom cannot
// run; the view is built here from the shapes they return.
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => undefined,
}));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useCurrentBtcBalance: () => undefined,
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({ useCurrentUtxos: () => undefined }));

afterEach(cleanup);

type PlainSendCoinsForView = Parameters<typeof activeSendBalanceView>[2];

const knownBalance: CurrentBtcBalance = {
  state: 'known',
  btc: createBtcBalance(createMoney(1_284_567, 'BTC')),
  unchecked: [],
};
const knownCoinSet: CoinSetState = { state: 'known' };
const spendableCoin = {
  txid: 'cd'.repeat(32),
  vout: 0,
  value: 50_000,
  address: 'bc1q',
  path: '',
  keyOrigin: '',
};
function coins(overrides: Partial<PlainSendCoins> = {}): PlainSendCoinsForView {
  return {
    status: 'ready',
    contentCheck: 'checked',
    spendable: [spendableCoin],
    keptOut: { assets: [], unknown: [], scanning: [] },
    unchecked: [],
    refetchCoins: () => Promise.resolve(),
    isRetrying: false,
    ...overrides,
  };
}

function renderLabel(view: ReturnType<typeof activeSendBalanceView>) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ActiveSendBalanceLabel view={view} />
      <ActiveSendBalanceNoticeLayout view={view} />
    </QueryClientProvider>
  );
}

describe('the active account in the recipient list', () => {
  it('reads "Scanning addresses" while the balance or the coin set loads', () => {
    for (const view of [
      activeSendBalanceView({ state: 'loading' }, knownCoinSet, coins()),
      activeSendBalanceView(knownBalance, { state: 'loading' }, coins()),
    ]) {
      renderLabel(view);
      expect(screen.getByTestId('active-send-balance-scanning').textContent).toBe(
        'Scanning addresses'
      );
      cleanup();
    }
  });

  it('reads "Checking…" while the coins are checked, as the send form does', () => {
    renderLabel(activeSendBalanceView(knownBalance, knownCoinSet, coins({ status: 'checking' })));
    expect(screen.getByTestId('active-send-balance-checking').textContent).toBe('Checking…');
  });

  it('reads "Balance unknown", with the reason and Try again above the list, when a read failed', () => {
    const retry = vi.fn();
    renderLabel(
      activeSendBalanceView(
        {
          state: 'unknown',
          errorMessage:
            'Bitcoin API (https://api.ordpool.space/api/address/bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh/txs): HTTP 503',
          isRetrying: false,
          retry,
        },
        knownCoinSet,
        coins()
      )
    );
    expect(screen.getByTestId('active-send-balance-failed').textContent).toBe('Balance unknown');
    expect(screen.getByTestId('active-send-balance-reason').textContent).toBe(
      'Reason: Bitcoin API (https://api.ordpool.space): HTTP 503'
    );
    fireEvent.click(screen.getByTestId('active-send-balance-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('reads "Balance unknown" with the reason when the coin set failed', () => {
    renderLabel(
      activeSendBalanceView(
        knownBalance,
        { state: 'unknown', errorMessage: 'utxos: HTTP 503', isRetrying: false, retry: vi.fn() },
        coins()
      )
    );
    expect(screen.getByTestId('active-send-balance-reason').textContent).toBe(
      'Reason: utxos: HTTP 503'
    );
  });

  it('reads "Unknown", with "N coin(s) could not be checked: <cause>" and Try again above the list', () => {
    renderLabel(
      activeSendBalanceView(
        knownBalance,
        knownCoinSet,
        coins({ unchecked: [{ coin: spendableCoin, cause: 'cat21-ord answered HTTP 503' }] })
      )
    );
    expect(screen.getByTestId('active-send-balance-unchecked').textContent).toBe('Unknown');
    expect(screen.getByTestId('active-send-balance-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(screen.getByTestId('active-send-balance-retry')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/BTC/u);
  });

  it('reads the spendable BTC total, not the account total, once the coins are settled', () => {
    renderLabel(activeSendBalanceView(knownBalance, knownCoinSet, coins()));
    expect(screen.getByTestId('active-send-balance').textContent).toMatch(/^0\.0005\sBTC$/u);
    expect(document.body.textContent).not.toMatch(/0\.01284567/u);
    expect(screen.queryByTestId('active-send-balance-retry')).toBeNull();
  });
});
