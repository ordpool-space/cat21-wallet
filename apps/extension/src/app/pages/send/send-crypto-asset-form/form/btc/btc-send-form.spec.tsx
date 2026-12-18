// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { isBefore } from '@tests/unit/document-order';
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
  useGetBtcAccountBalanceWithoutQuoteQuery: () => balanceQuery.current,
}));
vi.mock('@app/query/bitcoin/utxos/utxos.query', () => ({
  useGetAccountUtxosQuery: () => coinQuery.current,
}));
vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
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
// The kept-out line itself renders; its links read the network and the rune etchings.
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/features/cat21-confirmation/cat21-funding-notice', () => ({
  useRuneEtchingTxids: () => ({}),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));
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
  data: createBtcBalance(createMoney(12_345, 'BTC')),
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
    balance: knownBalance.data,
    calcMaxSpend: () => ({ spendableBitcoin: { toNumber: () => 0 } }),
    chooseTransactionFee: () => Promise.resolve(),
    currentNetwork: { chain: { bitcoin: { mode: 'mainnet' } } },
    formRef: { current: null },
    isSendingMax: false,
    onFormStateChange: vi.fn(),
    onSetIsSendingMax: vi.fn(),
    sendCoins: {
      status: 'ready',
      contentCheck: 'checked',
      spendable: [],
      keptOut: { assets: [], unknown: [], scanning: [] },
    },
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
    expect(useBtcSendForm).toHaveBeenCalledWith(knownBalance.data);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeNull();
  });

  it('offers no "Reject": a wallet screen has no request to answer', () => {
    balanceQuery.current = failedRead;
    coinQuery.current = knownCoins;
    renderPage();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceReject)).toBeNull();
  });

  // HACK -- Cat21: the CTA waits for the plain send's coins (`plainSendCta`).
  it('holds Continue with "Checking your coins…" while coins are scanned', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: { ...result.sendCoins, status: 'checking' },
    });
    renderPage();
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    expect(cta.textContent).toBe('Checking your coins…');
    expect(cta.hasAttribute('disabled')).toBe(true);
  });

  // HACK -- Cat21: "Available balance" is what the send can pay from.
  it('shows the spendable coins as the available balance, not the account balance', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: { ...result.sendCoins, spendable: [{ txid: 'aa', vout: 0, value: 5_000 }] },
    });
    renderPage();
    expect(screen.getByText('0.00005 BTC')).toBeTruthy();
    expect(screen.queryByText('0.00012345 BTC')).toBeNull();
  });

  it('shows no available number while the coins are checked', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: {
        ...result.sendCoins,
        status: 'checking',
        spendable: [{ txid: 'aa', vout: 0, value: 5_000 }],
      },
    });
    renderPage();
    expect(screen.getByText('Checking…')).toBeTruthy();
    expect(screen.queryByText(/BTC$/u)).toBeNull();
  });

  it('shows "Unknown" as the available balance when the coins could not be read', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: { ...result.sendCoins, status: 'coins-unknown' },
    });
    renderPage();
    expect(screen.getByText('Unknown')).toBeTruthy();
    expect(screen.queryByText(/BTC$/u)).toBeNull();
  });

  it('shows the unchecked coins as the available balance on a network without indexes', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: {
        ...result.sendCoins,
        contentCheck: 'not-checkable',
        spendable: [{ txid: 'aa', vout: 0, value: 7_000 }],
      },
    });
    renderPage();
    expect(screen.getByText('0.00007 BTC')).toBeTruthy();
  });

  // HACK -- Cat21: the warnings are read before the CTA.
  it.each([
    [
      'the kept-out line',
      {
        keptOut: {
          assets: [
            {
              coin: { txid: 'bb', vout: 0, value: 9_000, address: 'bc1q', path: '', keyOrigin: '' },
              assets: {
                inscriptionIds: [`${'ab'.repeat(32)}i0`],
                runeNames: [],
                catIds: [],
                cats: [],
                catSat: null,
                rareSat: null,
                runeBalances: null,
                rareSats: [],
                incomplete: false,
              },
            },
          ],
          unknown: [],
          scanning: [],
        },
      },
      SendCryptoAssetSelectors.PlainSendKeptOutAsset,
    ],
    [
      'the "can’t be checked" notice',
      { contentCheck: 'not-checkable' },
      SendCryptoAssetSelectors.PlainSendNotCheckable,
    ],
  ])('shows %s before Continue', (_label, sendCoins, warningTestId) => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({ ...result, sendCoins: { ...result.sendCoins, ...sendCoins } });
    renderPage();
    const warning = screen.getByTestId(warningTestId);
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    expect(isBefore(warning, cta)).toBe(true);
  });

  it('offers Continue once the coins are settled, unchecked ones included', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: { ...result.sendCoins, contentCheck: 'not-checkable' },
    });
    renderPage();
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    expect(cta.textContent).toBe('Continue');
    expect(cta.hasAttribute('disabled')).toBe(false);
  });
});
