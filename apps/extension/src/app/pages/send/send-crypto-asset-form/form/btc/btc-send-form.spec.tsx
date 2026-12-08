// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BtcSendForm } from './btc-send-form';

/* HACK -- Cat21: the BTC send form opens only on a known balance and coin
   set; with either unread the page says the balance is unknown instead. The
   balance and coin queries are mocked at their boundary with the fields
   `toFetchState` reads; the form's hook and the page header are mocked as
   the page's collaborators, and the form itself is not rendered here. */

const balanceQuery = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});
const coinQuery = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});

vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceQuery: () => balanceQuery.current,
}));
vi.mock('@app/query/bitcoin/utxos/utxos.query', () => ({
  useGetAccountUtxosQuery: () => coinQuery.current,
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
  useNativeSegwitAccountRequest: () => ({ account: {} }),
}));
const useBtcSendForm = vi.hoisted(() => vi.fn());
vi.mock('./use-btc-send-form', () => ({ useBtcSendForm }));
// The form's fields, never rendered on these paths, load the signing libraries.
vi.mock('../../family/bitcoin/components/bitcoin-recipient-field', () => ({
  TransferRecipientField: () => null,
}));
vi.mock('../../family/bitcoin/components/bitcoin-send-max-button', () => ({
  BitcoinSendMaxButton: () => null,
}));
vi.mock('../../components/amount-field', () => ({ AmountField: () => null }));
vi.mock('../../components/send-fiat-value', () => ({ SendFiatValue: () => null }));
vi.mock('../../hooks/use-send-form-route-state', () => ({ useSendFormRouteState: () => ({}) }));
vi.mock('../../components/selected-asset-field', () => ({ SelectedAssetField: () => null }));
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => undefined,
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

afterEach(() => {
  cleanup();
  useBtcSendForm.mockReset();
});

/** What the form reads from `useBtcSendForm`, for the case it renders. */
function formHookResult() {
  return {
    balance: knownBalance.data.btc,
    calcMaxSpend: () => ({ spendableBitcoin: { toNumber: () => 0 } }),
    chooseTransactionFee: () => Promise.resolve(),
    currentNetwork: { chain: { bitcoin: { mode: 'mainnet' } } },
    formRef: { current: null },
    isSendingMax: false,
    onFormStateChange: vi.fn(),
    onSetIsSendingMax: vi.fn(),
    utxos: { available: [] },
    validationSchema: undefined,
  };
}

function renderPage() {
  render(
    <RadixTooltip.Provider>
      <MemoryRouter>
        <BtcSendForm />
      </MemoryRouter>
    </RadixTooltip.Provider>
  );
}

describe('BtcSendForm', () => {
  it('says the balance is unknown while the balance is unread', () => {
    balanceQuery.current = failedRead;
    coinQuery.current = knownCoins;
    renderPage();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
  });

  it('says the coins are unknown while they are unread, even with a known balance', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = failedRead;
    renderPage();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown).textContent).toContain(
      'Coins unknown'
    );
    expect(useBtcSendForm).not.toHaveBeenCalled();
  });

  it('opens the form on the known balance once balance and coins are known', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    useBtcSendForm.mockReturnValue(formHookResult());
    renderPage();
    expect(screen.getByTestId(SendCryptoAssetSelectors.SendForm)).toBeTruthy();
    expect(useBtcSendForm).toHaveBeenCalledWith(knownBalance.data.btc);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeNull();
  });

  it('offers no "Reject": a wallet screen has no request to answer', () => {
    balanceQuery.current = failedRead;
    coinQuery.current = knownCoins;
    renderPage();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceReject)).toBeNull();
  });
});
