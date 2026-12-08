// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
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
  useGetBtcAccountBalanceQuery: () => query.current,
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
    renderContainer();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
    expect(screen.queryByTestId('rpc-send-form')).toBeNull();
  });

  it('shows the send request once the balance is known', () => {
    query.current = {
      ...failedRead,
      isError: false,
      error: null,
      data: {
        account: {},
        btc: createBtcBalance(createMoney(12_345, 'BTC')),
        quote: createBtcBalance(createMoney(1, 'USD')),
      },
    };
    renderContainer();
    expect(screen.getByTestId('rpc-send-form')).toBeTruthy();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeNull();
  });
});
