// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMarketData, createMarketPair } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import type { PlainSendCoins } from '@app/features/plain-send-coins/plain-send-coins.types';
import type { CurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
import type { CoinSetState } from '@app/query/bitcoin/utxos/utxos.hooks';

import {
  ActiveAccountSendBalance,
  ActiveSendBalanceLabel,
  ActiveSendBalanceNoticeLayout,
  activeSendBalanceView,
} from './active-account-send-balance';

/* HACK -- Cat21: in the recipient list the active account shows what the send
   form it opens from shows. The balance, the coin sets and the plain-send
   coins are given in the shapes their hooks return (the hooks are mocked:
   they load the signing libraries, which jsdom cannot run); the services the
   plain-send module names are mocked as its boundary. */

const reads = vi.hoisted(() => {
  const stub: {
    balance: object;
    accountCoinSet: object;
    paymentCoinSet: object;
    coins: object;
    price: object | null;
  } = { balance: {}, accountCoinSet: {}, paymentCoinSet: {}, coins: {}, price: null };
  return stub;
});

vi.mock('@leather.io/services', () => ({}));
// The private-mode text needs the store; it shows its children when private mode is off.
vi.mock('@app/components/privacy/private-text', () => ({
  PrivateText: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => reads.coins,
}));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useCurrentBtcBalance: () => reads.balance,
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ coinState: reads.accountCoinSet }),
  useCurrentNativeSegwitUtxos: () => ({ coinState: reads.paymentCoinSet }),
}));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useBtcPrice: () => ({ isLoading: false, price: reads.price }),
}));

afterEach(cleanup);

const knownBalance: CurrentBtcBalance = {
  state: 'known',
  btc: createBtcBalance(createMoney(1_284_567, 'BTC')),
  unchecked: [],
};
const known: CoinSetState = { state: 'known' };
const spendableCoin = {
  txid: 'cd'.repeat(32),
  vout: 0,
  value: 50_000,
  address: 'bc1q',
  path: '',
  keyOrigin: '',
};
function coins(overrides: Partial<PlainSendCoins> = {}): PlainSendCoins {
  return {
    status: 'ready',
    contentCheck: 'checked',
    spendable: [spendableCoin],
    keptOut: { assets: [], unknown: [], scanning: [] },
    unchecked: [],
    ...overrides,
  };
}
function failedRead(errorMessage: string, isRetrying = false) {
  const read: CoinSetState & { retry: ReturnType<typeof vi.fn> } = {
    state: 'unknown',
    errorMessage,
    isRetrying,
    retry: vi.fn(),
  };
  return read;
}

function renderLabel(view: ReturnType<typeof activeSendBalanceView>) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ActiveSendBalanceLabel dollars={null} view={view} />
      <ActiveSendBalanceNoticeLayout view={view} />
    </QueryClientProvider>
  );
}

describe('the active account in the recipient list', () => {
  it('reads "Scanning addresses" while the balance or a coin set loads', () => {
    for (const view of [
      activeSendBalanceView({ state: 'loading' }, known, known, coins()),
      activeSendBalanceView(knownBalance, { state: 'loading' }, known, coins()),
      activeSendBalanceView(knownBalance, known, { state: 'loading' }, coins()),
    ]) {
      renderLabel(view);
      expect(screen.getByTestId('active-send-balance-scanning').textContent).toBe(
        'Scanning addresses'
      );
      cleanup();
    }
  });

  it('reads "Checking…" while the coins are checked, as the send form does', () => {
    renderLabel(activeSendBalanceView(knownBalance, known, known, coins({ status: 'checking' })));
    expect(screen.getByTestId('active-send-balance-checking').textContent).toBe('Checking…');
  });

  it('reads "Balance unknown", with the reason and Try again above the list, when a read failed', () => {
    const balance = failedRead(
      'Bitcoin API (https://api.ordpool.space/api/address/bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh/txs): HTTP 503',
      true
    );
    renderLabel(activeSendBalanceView(balance, known, known, coins()));
    expect(screen.getByTestId('active-send-balance-failed').textContent).toBe('Balance unknown');
    expect(screen.getByTestId('active-send-balance-reason').textContent).toBe(
      'Reason: Bitcoin API (https://api.ordpool.space): HTTP 503'
    );
    const retry = screen.getByTestId('active-send-balance-retry');
    expect(retry.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(retry);
    expect(balance.retry).toHaveBeenCalledTimes(1);
  });

  it('reads "Coins unknown", as the send form titles it, when the account coin set failed', () => {
    const accountCoinSet = failedRead('utxos: HTTP 503');
    renderLabel(activeSendBalanceView(knownBalance, accountCoinSet, known, coins()));
    expect(screen.getByTestId('active-send-balance-failed').textContent).toBe('Coins unknown');
    expect(screen.getByTestId('active-send-balance-reason').textContent).toBe(
      'Reason: utxos: HTTP 503'
    );
    fireEvent.click(screen.getByTestId('active-send-balance-retry'));
    expect(accountCoinSet.retry).toHaveBeenCalledTimes(1);
  });

  it('reads "Unknown", as the send form available line does, when the payment coins failed', () => {
    const paymentCoinSet = failedRead('utxos: HTTP 503');
    renderLabel(activeSendBalanceView(knownBalance, known, paymentCoinSet, coins()));
    expect(screen.getByTestId('active-send-balance-failed').textContent).toBe('Unknown');
    expect(screen.getByTestId('active-send-balance-reason').textContent).toBe(
      'Reason: utxos: HTTP 503'
    );
    fireEvent.click(screen.getByTestId('active-send-balance-retry'));
    expect(paymentCoinSet.retry).toHaveBeenCalledTimes(1);
  });

  it('decides on the balance first, as the send form does', () => {
    renderLabel(
      activeSendBalanceView(failedRead('prices: HTTP 503'), { state: 'loading' }, known, coins())
    );
    expect(screen.getByTestId('active-send-balance-failed').textContent).toBe('Balance unknown');
  });

  it('reads "Unknown", with "N coin(s) could not be checked: <cause>" and Try again above the list', () => {
    renderLabel(
      activeSendBalanceView(
        knownBalance,
        known,
        known,
        coins({ unchecked: [{ coin: spendableCoin, cause: 'cat21-ord answered HTTP 503' }] })
      )
    );
    expect(screen.getByTestId('active-send-balance-unchecked').textContent).toBe('Unknown');
    expect(screen.getByTestId('active-send-balance-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(screen.getByTestId('active-send-balance-retry').getAttribute('aria-busy')).toBe('false');
    expect(document.body.textContent).not.toMatch(/BTC|\d\ssats/u);
  });

  it('reads the spendable BTC total, not the account total, once the coins are settled', () => {
    renderLabel(activeSendBalanceView(knownBalance, known, known, coins()));
    expect(screen.getByTestId('active-send-balance').textContent).toMatch(/^50\s000\ssats$/u);
    expect(document.body.textContent).not.toMatch(/0\.01284567/u);
    expect(screen.queryByTestId('active-send-balance-retry')).toBeNull();
  });

  it('reads the hooks the send form reads', () => {
    reads.balance = knownBalance;
    reads.accountCoinSet = known;
    reads.paymentCoinSet = failedRead('utxos: HTTP 503');
    reads.coins = coins();
    render(<ActiveAccountSendBalance />);
    expect(screen.getByTestId('active-send-balance-failed').textContent).toBe('Unknown');
    cleanup();
    reads.paymentCoinSet = known;
    render(<ActiveAccountSendBalance />);
    expect(screen.getByTestId('active-send-balance').textContent).toMatch(/^50\s000\ssats$/u);
  });

  it('has the value of what it can pay in dollars below, and an empty line without a price', () => {
    reads.balance = knownBalance;
    reads.accountCoinSet = known;
    reads.paymentCoinSet = known;
    reads.coins = coins();
    reads.price = createMarketData(createMarketPair('BTC', 'USD'), createMoney(5_927_300, 'USD'));
    render(<ActiveAccountSendBalance />);
    expect(screen.getByTestId('active-send-balance').textContent).toMatch(/^50\s000\ssats$/u);
    expect(screen.getByTestId('active-send-balance-dollars').textContent).toBe('$29.64');
    cleanup();
    reads.price = null;
    render(<ActiveAccountSendBalance />);
    expect(screen.getByTestId('active-send-balance').textContent).toMatch(/^50\s000\ssats$/u);
    expect(screen.getByTestId('active-send-balance-dollars').textContent).toBe('');
  });

  it('has no dollars beside an amount that is not known', () => {
    reads.balance = failedRead('utxos: HTTP 503');
    reads.accountCoinSet = known;
    reads.paymentCoinSet = known;
    reads.coins = coins();
    reads.price = createMarketData(createMarketPair('BTC', 'USD'), createMoney(5_927_300, 'USD'));
    render(<ActiveAccountSendBalance />);
    expect(screen.getByTestId('active-send-balance-failed').textContent).toBe('Balance unknown');
    expect(screen.getByTestId('active-send-balance-dollars').textContent).toBe('');
  });
});
