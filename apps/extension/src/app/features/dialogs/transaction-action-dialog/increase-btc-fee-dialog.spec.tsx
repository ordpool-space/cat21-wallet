// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

import { IncreaseBtcFeeSheet } from './increase-btc-fee-dialog';

/* HACK -- Cat21: the fee bump dialog says "Balance unknown" for an unread
   balance, never 0, and offers no replacement while its coins are unread
   (they name the keys that sign the replacement). The balance and coin
   queries are mocked at their boundary with the fields `toFetchState` reads;
   the transaction, the fee hook, the fee input and the actions are mocked as
   the dialog's collaborators. */

const balanceQuery = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});
const coinQuery = vi.hoisted(() => {
  const stub: { current: object; signing: object } = { current: {}, signing: {} };
  return stub;
});

vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceQuery: () => balanceQuery.current,
}));
// The native segwit request (the replacement's signing coins) excludes taproot.
vi.mock('@app/query/bitcoin/utxos/utxos.query', () => ({
  useGetAccountUtxosQuery: (request: { exclusions?: object }) =>
    request.exclusions ? coinQuery.signing : coinQuery.current,
}));
vi.mock('@leather.io/services', () => ({
  emptyUtxos: { available: [], confirmed: [], inbound: [], outbound: [] },
  getHttpCacheService: () => ({ clear: () => Promise.resolve() }),
  getUtxosService: () => ({ getAccountUtxos: () => Promise.resolve() }),
}));
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));
vi.mock('@app/services/accounts/use-native-segwit-account-request', () => ({
  useNativeSegwitAccountRequest: () => ({ account: {}, exclusions: { taprootAddresses: true } }),
}));
vi.mock('@app/common/hooks/use-location-state', () => ({
  useLocationStateWithCache: () => ({ txid: 'aa', fee: 200, vin: [], vout: [] }),
}));
vi.mock('./hooks/use-btc-increase-fee', () => ({
  useBtcIncreaseFee: () => ({
    isBroadcasting: false,
    onSubmit: () => Promise.resolve(),
    validationSchema: undefined,
    recipients: [],
    minimumFeeRate: 2,
  }),
}));
vi.mock('@app/components/bitcoin-transaction-item/bitcoin-transaction-item', () => ({
  BitcoinTransactionItem: () => null,
}));
vi.mock('@app/components/bitcoin-custom-fee/bitcoin-custom-fee-input', () => ({
  BitcoinCustomFeeInput: () => <div data-testid="fee-input" />,
}));
vi.mock('./components/transaction-actions', () => ({
  TransactionActions: ({ isDisabled }: { isDisabled: boolean }) => (
    <button data-testid="bump-submit" disabled={isDisabled} />
  ),
}));

const failedRead = {
  isLoading: false,
  isError: true,
  isFetching: false,
  error: new Error('utxos: HTTP 503'),
  refetch: () => Promise.resolve(),
};
const knownBalance = {
  ...failedRead,
  isError: false,
  error: null,
  data: {
    account: {},
    btc: createBtcBalance(createMoney(12_345, 'BTC')),
    quote: createBtcBalance(createMoney(1, 'USD')),
  },
};
const knownCoins = {
  ...failedRead,
  isError: false,
  error: null,
  data: { available: [], confirmed: [], inbound: [], outbound: [] },
};

afterEach(cleanup);

function renderSheet() {
  render(
    <RadixTooltip.Provider>
      <MemoryRouter initialEntries={[RouteUrls.IncreaseBtcFee]}>
        <IncreaseBtcFeeSheet />
      </MemoryRouter>
    </RadixTooltip.Provider>
  );
}

describe('IncreaseBtcFeeSheet', () => {
  it('says "Balance unknown" for an unread balance, and shows no amount', () => {
    balanceQuery.current = failedRead;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    renderSheet();
    expect(screen.getByText('Balance unknown')).toBeTruthy();
    expect(screen.queryByText(/BTC/u)).toBeNull();
  });

  it('shows the balance it read', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    renderSheet();
    expect(screen.getByText('Balance: 0.00012345 BTC')).toBeTruthy();
    expect(screen.getByTestId('fee-input')).toBeTruthy();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(false);
  });

  it('offers no replacement while its signing coins are unread', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = failedRead;
    renderSheet();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
    expect(screen.queryByTestId('fee-input')).toBeNull();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(true);
  });

  // The fee preview and the taproot check before the broadcast read the whole
  // account's coins, a query of its own.
  it("offers no replacement while the whole account's coins are unread", () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = failedRead;
    coinQuery.signing = knownCoins;
    renderSheet();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown).textContent).toContain(
      'Coins unknown'
    );
    expect(screen.queryByTestId('fee-input')).toBeNull();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(true);
  });
});
