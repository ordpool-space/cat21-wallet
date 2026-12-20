// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { RpcSendTransferContainer } from './rpc-send-transfer-container';

/* HACK -- Cat21: a site's send request is not shown against a balance that
   could not be read; the window says the balance is unknown. The balance
   query is mocked at its boundary with the fields `toFetchState` reads; the
   request, price, coins and fee editor are mocked as the screen's
   collaborators. */

const query = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});
vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceWithoutQuoteQuery: () => query.current,
}));
const coinQuery = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});
vi.mock('@app/query/bitcoin/utxos/utxos.query', () => ({
  useGetAccountUtxosQuery: () => coinQuery.current,
}));
vi.mock('@leather.io/services', () => ({
  emptyUtxos: { available: [], confirmed: [], inbound: [], outbound: [] },
  getHttpCacheService: () => ({ clear: () => Promise.resolve() }),
  getUtxosService: () => ({ getAccountUtxos: () => Promise.resolve() }),
}));
vi.mock('@app/services/accounts/use-native-segwit-account-request', () => ({
  useNativeSegwitAccountRequest: () => ({ account: {} }),
}));
const closeWindow = vi.hoisted(() => vi.fn());
vi.mock('@shared/utils', async importOriginal => ({
  ...(await importOriginal<object>()),
  closeWindow,
}));
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));
vi.mock('./use-rpc-send-transfer', () => ({ useRpcSendTransfer: () => ({ recipients: [] }) }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => undefined,
}));
vi.mock('@app/components/loaders/bitcoin-utxos-loader', () => ({
  BitcoinUtxosLoader: () => <div data-testid="rpc-send-form" />,
}));
// The plain send's coins (`usePlainSendCoins`), mocked as the screen's
// collaborator: settled, nothing kept out.
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({
    status: 'ready',
    contentCheck: 'checked',
    spendable: [],
    keptOut: { assets: [], unknown: [], scanning: [] },
    retryScans: () => undefined,
    isRetrying: false,
    refetchCoins: () => Promise.resolve(),
  }),
}));
vi.mock('@app/features/plain-send-coins/plain-send-coins-notice', () => ({
  PlainSendCoinsNotice: () => null,
  PlainSendHeld: () => null,
}));
// Every offered rate is covered by the coins. Whether the screen asked for
// fee rates is read from the last call's `enabled`.
const feeQuotes = vi.hoisted(() => {
  const stub: { enabled: boolean | null } = { enabled: null };
  return stub;
});
vi.mock('@app/features/plain-send-coins/plain-send-fees', () => ({
  usePlainSendFeeQuotes: (args: { enabled: boolean }) => {
    feeQuotes.enabled = args.enabled;
    return { quotes: null, isLoading: true };
  },
  coversEveryOption: () => true,
}));
vi.mock('@app/features/fee-editor/bitcoin/bitcoin-fee-editor.provider', () => ({
  BitcoinFeeEditorProvider: () => null,
}));

const failedRead = {
  isLoading: false,
  isError: true,
  isFetching: false,
  error: new Error('utxos: HTTP 503'),
  refetch: () => Promise.resolve(),
};

const knownBalance = {
  isLoading: false,
  isError: false,
  isFetching: false,
  error: null,
  refetch: () => Promise.resolve(),
  data: createBtcBalance(createMoney(12_345, 'BTC')),
};
const knownCoins = {
  isLoading: false,
  isError: false,
  isFetching: false,
  error: null,
  refetch: () => Promise.resolve(),
  data: { available: [], confirmed: [], inbound: [], outbound: [] },
};

afterEach(cleanup);

function renderContainer() {
  render(
    <MemoryRouter>
      <RpcSendTransferContainer />
    </MemoryRouter>
  );
}

describe('RpcSendTransferContainer', () => {
  it('says the balance is unknown and shows no send request', () => {
    query.current = failedRead;
    coinQuery.current = knownCoins;
    renderContainer();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
    expect(screen.queryByTestId('rpc-send-form')).toBeNull();
  });

  it('shows the send request once the balance and the coins are known', () => {
    query.current = knownBalance;
    coinQuery.current = knownCoins;
    renderContainer();
    expect(screen.getByTestId('rpc-send-form')).toBeTruthy();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeNull();
  });

  it('shows no send request while the coins are unread, even with a known balance', () => {
    query.current = knownBalance;
    coinQuery.current = failedRead;
    renderContainer();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
    expect(screen.queryByTestId('rpc-send-form')).toBeNull();
  });

  // A request that cannot be offered asks the network for no fee rates.
  it('asks for fee rates only once the balance and the coins are known', () => {
    query.current = failedRead;
    coinQuery.current = knownCoins;
    renderContainer();
    expect(feeQuotes.enabled).toBe(false);
    cleanup();

    query.current = knownBalance;
    coinQuery.current = failedRead;
    renderContainer();
    expect(feeQuotes.enabled).toBe(false);
    cleanup();

    query.current = knownBalance;
    coinQuery.current = knownCoins;
    renderContainer();
    expect(feeQuotes.enabled).toBe(true);
  });

  // Closing the window is how the site gets its rejection (the background
  // answers a request whose window closed); "Reject" takes the same path.
  it('rejects the site request on "Reject" by closing the window', () => {
    closeWindow.mockClear();
    query.current = failedRead;
    coinQuery.current = knownCoins;
    renderContainer();
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceReject));
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it('rejects the site request on "Reject" while the coins are unread', () => {
    closeWindow.mockClear();
    query.current = knownBalance;
    coinQuery.current = failedRead;
    renderContainer();
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceReject));
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });
});

describe('RpcSendTransfer: an unchecked coin', () => {
  it.todo('the signing account card reads "Unknown" with the reason, no number');
});
