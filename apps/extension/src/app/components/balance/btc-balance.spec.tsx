// @vitest-environment jsdom
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BtcAccountBalanceWithoutQuote } from '@leather.io/services';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BtcBalance } from './btc-balance';

/* HACK -- Cat21: the balance caption says the balance is unknown when the read
   failed, instead of showing 0 BTC. The balance query is mocked at its
   boundary with the fields `toFetchState` reads. */

interface BalanceQueryStub {
  data?: BtcAccountBalanceWithoutQuote;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch(): Promise<unknown>;
}

const query = vi.hoisted(() => {
  const stub: { current: BalanceQueryStub } = {
    current: { isLoading: false, isError: false, error: null, refetch: () => Promise.resolve() },
  };
  return stub;
});

/* HACK -- Cat21: "Try again" makes the next address scan a full one; the scan
   service is the module's IO boundary. */
const forgetAddressScanFrontiers = vi.hoisted(() => vi.fn());
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers }));
vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceWithoutQuoteQuery: () => query.current,
}));
// The dollar value comes from the services package, which also loads the signing
// libraries, which jsdom cannot run; nothing here calls them.
vi.mock('@leather.io/bitcoin', () => ({}));
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/store/settings/settings.actions', () => ({ useTogglePrivateMode: () => vi.fn() }));
// "Try again" reads the balances again; the query client is the boundary.
const retry = vi.hoisted(() => vi.fn());
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry }),
}));

afterEach(cleanup);

const uncheckedCoin = {
  txid: 'd'.repeat(64),
  vout: 0,
  value: 8_000,
  height: 840_000,
  address: 'bc1qtest',
  path: "m/84'/0'/0'/0/0",
  keyOrigin: '00000000/84h/0h/0h/0/0',
};

function renderBalance() {
  render(
    <RadixTooltip.Provider>
      <BtcBalance />
    </RadixTooltip.Provider>
  );
}

describe('BtcBalance', () => {
  it('says the balance is unknown when the read failed, and shows no amount', () => {
    query.current = { ...query.current, isError: true, error: new Error('utxos: HTTP 503') };
    renderBalance();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownCaption).textContent).toBe(
      'Balance unknown'
    );
    expect(screen.queryByText(/BTC/u)).toBeNull();
  });

  it('shows the available balance it read', () => {
    query.current = {
      ...query.current,
      isError: false,
      error: null,
      data: { btc: createBtcBalance(createMoney(12_345, 'BTC')), unchecked: [] },
    };
    renderBalance();
    expect(screen.getByText('0.00012345 BTC')).toBeTruthy();
  });
});

describe('BtcBalance: an unchecked coin', () => {
  it('"Unknown", "1 coin could not be checked: <cause>" and Try again, no number', () => {
    query.current = {
      ...query.current,
      isError: false,
      error: null,
      data: {
        btc: createBtcBalance(createMoney(12_345, 'BTC')),
        unchecked: [{ utxo: uncheckedCoin, cause: 'cat21-ord answered HTTP 503' }],
      },
    };
    renderBalance();
    expect(screen.getByTestId('btc-balance-unchecked-unknown').textContent).toBe('Unknown');
    expect(screen.getByTestId('btc-balance-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(screen.queryByText(/BTC|\d\.\d/u)).toBeNull();
    fireEvent.click(screen.getByTestId('btc-balance-unchecked-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
