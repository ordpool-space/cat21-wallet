// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BitcoinChooseFee } from '@app/features/bitcoin-choose-fee/bitcoin-choose-fee';
import { RpcSendTransferContainer } from '@app/pages/rpc-send-transfer/rpc-send-transfer-container';
import { BtcSendForm } from '@app/pages/send/send-crypto-asset-form/form/btc/btc-send-form';

import { PlainSendCoinsNotice } from './plain-send-coins-notice';
import {
  assetDetails,
  cleanScan,
  coin,
  hasAssets,
  paymentAddress,
} from './plain-send-coins.fixtures';
import { coinOutpoint } from './plain-send-coins.model';
import { usePlainSendCoins } from './use-plain-send-coins';

/**
 * Every place that spends plain-send coins and has a button, in one table: its
 * button is off while coins are read again, and says so. The places run on the
 * real `usePlainSendCoins`, which holds them; a new form with a button belongs
 * in the table. The signPsbt window has the same test in psbt-signer.spec.tsx.
 */

const clean = coin('1', paymentAddress, 90_000);
const flaky = coin('3', paymentAddress, 30_000);
const unread = coin('5', paymentAddress, 5_000);

const mocks = vi.hoisted(() => ({
  classify: vi.fn<(outpoint: string) => Promise<unknown>>(),
  unchecked: [] as unknown[],
  isReadingCoins: false,
  covers: true,
}));

vi.mock('@app/common/made-for', () => ({
  useMadeFor: () => ({ accountId: 'aabbccdd:0', networkId: 'mainnet' }),
}));
vi.mock('./classify-coin', () => ({ classifyOutpointAt: mocks.classify }));
vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => {
  function read() {
    return {
      coinState: { state: 'known' },
      utxos: { available: [clean, flaky], unchecked: mocks.unchecked },
      isReading: mocks.isReadingCoins,
      refetchUtxos: () => Promise.resolve(),
      readAgain: () => Promise.resolve(),
    };
  }
  return { useCurrentNativeSegwitUtxos: read, useCurrentUtxos: read };
});
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useCurrentBtcBalance: () => ({
    state: 'known',
    btc: createBtcBalance(createMoney(120_000, 'BTC')),
    unchecked: [],
  }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'mainnet', bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/services/accounts/use-account-request', () => ({ useAccountRequest: () => ({}) }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => undefined,
}));
vi.mock('@app/query/common/account-balance/retry-failed-btc-reads', () => ({
  readFailedBtcReads: () => Promise.resolve(),
}));
vi.mock('@app/features/cat21-confirmation/cat21-funding-notice', () => ({
  useRuneEtchingTxids: () => ({}),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));

// The fee list: its fees are one button.
vi.mock('@app/components/bitcoin-custom-fee/bitcoin-custom-fee', () => ({
  BitcoinCustomFee: () => null,
}));
vi.mock('@app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee', () => ({
  MAX_FEE_RATE_MULTIPLIER: 50,
}));
vi.mock('@app/features/bitcoin-choose-fee/components/choose-fee-tabs', () => ({
  ChooseFeeTabs: () => <button>Fee</button>,
  CustomFeeTabs: { Recommended: 'recommended', Custom: 'custom' },
}));

// The send form: its fields load the signing libraries.
vi.mock('@app/pages/send/send-crypto-asset-form/form/btc/use-btc-send-form', () => ({
  useBtcSendForm: () => ({
    balance: createBtcBalance(createMoney(120_000, 'BTC')),
    calcMaxSpend: () => ({ spendableBitcoin: { toNumber: () => 0 } }),
    chooseTransactionFee: () => Promise.resolve(),
    currentNetwork: { chain: { bitcoin: { mode: 'mainnet' } } },
    formRef: { current: null },
    isSendingMax: false,
    onFormStateChange: vi.fn(),
    onSetIsSendingMax: vi.fn(),
    sendCoins: usePlainSendCoins(),
    validationSchema: undefined,
  }),
}));
vi.mock(
  '@app/pages/send/send-crypto-asset-form/family/bitcoin/components/bitcoin-recipient-field',
  () => ({ TransferRecipientField: () => null })
);
vi.mock(
  '@app/pages/send/send-crypto-asset-form/family/bitcoin/components/bitcoin-send-max-button',
  () => ({ BitcoinSendMaxButton: () => null })
);
vi.mock('@app/pages/send/send-crypto-asset-form/components/amount-field', () => ({
  AmountField: () => null,
}));
vi.mock('@app/pages/send/send-crypto-asset-form/components/send-fiat-value', () => ({
  SendFiatValue: () => null,
}));
vi.mock('@app/pages/send/send-crypto-asset-form/components/selected-asset-field', () => ({
  SelectedAssetField: () => null,
}));
vi.mock('@app/pages/send/send-crypto-asset-form/hooks/use-send-form-route-state', () => ({
  useSendFormRouteState: () => ({}),
}));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));

// The sendTransfer window: its page is the kept-out line and "Approve".
vi.mock('@app/pages/rpc-send-transfer/use-rpc-send-transfer', () => ({
  useRpcSendTransfer: () => ({ recipients: [] }),
}));
vi.mock('./plain-send-fees', () => ({
  usePlainSendFeeQuotes: () => ({ quotes: {}, lastQuotes: {} }),
  coversEveryOption: () => mocks.covers,
  heldForShortfall: () => null,
}));
function SendTransferPage() {
  return (
    <>
      <PlainSendCoinsNotice coins={usePlainSendCoins()} isUseSaid={false} />
      <button>Approve</button>
    </>
  );
}
vi.mock('@app/components/loaders/bitcoin-utxos-loader', () => ({
  BitcoinUtxosLoader: () => <SendTransferPage />,
}));
vi.mock('@app/features/fee-editor/bitcoin/bitcoin-fee-editor.provider', () => ({
  BitcoinFeeEditorProvider: () => null,
}));

const places: [string, string, () => ReactNode][] = [
  ['the sendTransfer window', 'Approve', () => <RpcSendTransferContainer />],
  ['the send form', 'Continue', () => <BtcSendForm />],
  [
    'the fee list',
    'Fee',
    () => (
      <BitcoinChooseFee
        amount={createMoney(10_000, 'BTC')}
        amountAtRate={() => createMoney(10_000, 'BTC')}
        selectedFeeRate={null}
        highFeeRate={3}
        defaultToCustomFee={false}
        feesList={<div />}
        isLoading={false}
        isSendingMax={false}
        onChooseFee={() => Promise.resolve()}
        onSetSelectedFeeType={() => undefined}
        onValidateBitcoinSpend={() => false}
        recipients={[]}
        recommendedFeeRate="1"
        showError={false}
      />
    ),
  ],
];

const checking = 'Checking your coins…';
/** Whether the button can be pressed. One that is not on the screen, or says why it waits, cannot. */
function isOn(name: string) {
  const button = screen.queryByRole('button', { name });
  return button !== null && !button.hasAttribute('disabled');
}
function retryButton() {
  return screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutRetry);
}
function keptOutText() {
  return screen.queryByTestId(SendCryptoAssetSelectors.PlainSendKeptOut)?.textContent;
}

function open(place: () => ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Screen() {
    return (
      <QueryClientProvider client={client}>
        <RadixTooltip.Provider>
          <MemoryRouter>{place()}</MemoryRouter>
        </RadixTooltip.Provider>
      </QueryClientProvider>
    );
  }
  const { rerender } = render(<Screen />);
  return { client, rerender: () => rerender(<Screen />) };
}

/** The next scan of the coin whose scan failed, for the test to answer. */
function nextScan() {
  const scan = Promise.withResolvers<unknown>();
  mocks.classify.mockImplementation(outpoint =>
    outpoint === coinOutpoint(flaky) ? scan.promise : Promise.resolve(cleanScan)
  );
  return scan;
}

beforeEach(() => {
  nextScan().reject(new Error('ord answered HTTP 503'));
});
afterEach(() => {
  cleanup();
  Object.assign(mocks, { unchecked: [], isReadingCoins: false, covers: true });
});

describe.each(places)('%s', (_, name, place) => {
  it('takes no press while Retry checks a coin again, until its content is there', async () => {
    open(place);
    await waitFor(() => expect(isOn(name)).toBe(true));
    const scan = nextScan();
    fireEvent.click(retryButton());
    await waitFor(() => expect(isOn(name)).toBe(false));
    expect(screen.getByText(checking)).toBeTruthy();
    scan.resolve(hasAssets(assetDetails.inscription));
    await waitFor(() => expect(isOn(name)).toBe(true));
    expect(screen.queryByText(checking)).toBeNull();
    expect(keptOutText()).toContain('nscription');
  });

  it('takes no press while a coin is checked again by itself', async () => {
    const { client } = open(place);
    await waitFor(() => expect(isOn(name)).toBe(true));
    const scan = nextScan();
    act(() => void client.refetchQueries());
    await waitFor(() => expect(isOn(name)).toBe(false));
    expect(screen.getByText(checking)).toBeTruthy();
    scan.reject(new Error('ord answered HTTP 503'));
    await waitFor(() => expect(isOn(name)).toBe(true));
  });

  it('takes no press while the coins are read again because one could not be checked', async () => {
    mocks.unchecked = [{ utxo: unread, cause: 'cat21-ord answered HTTP 503' }];
    const { rerender } = open(place);
    await waitFor(() => expect(isOn(name)).toBe(true));
    mocks.isReadingCoins = true;
    rerender();
    expect(isOn(name)).toBe(false);
    mocks.isReadingCoins = false;
    rerender();
    expect(isOn(name)).toBe(true);
  });
});

it('a window whose coins fall short keeps saying so while they are read again by themselves', async () => {
  mocks.covers = false;
  const { client } = open(() => <RpcSendTransferContainer />);
  await screen.findByText('Available balance insufficient');
  const said = document.body.textContent;
  const scan = nextScan();
  act(() => void client.refetchQueries());
  await waitFor(() => expect(client.isFetching()).toBe(1));
  expect(document.body.textContent).toBe(said);
  scan.reject(new Error('ord answered HTTP 503'));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(document.body.textContent).toBe(said);
});
