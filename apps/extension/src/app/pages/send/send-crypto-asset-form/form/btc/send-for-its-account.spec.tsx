// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the four pages of a plain send on their routes, the choice of coins, the
 *         transaction, its signature, and the way an open page hears of another account
 * Faked:  the stored wallet's account and network, each account's coins and balance, the
 *         scan of the coins, the fee rates, the price, the page header, the service worker
 * Proves: a send is made for the account and the network it was begun with, and for no other
 */
import '@tests/unit/jsdom-bytes';

import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import * as btc from '@scure/btc-signer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import {
  fingerprint,
  secondAccountKeys,
  segwitKey,
  switchBack,
  switchToSecondAccount,
  switchToTestnet4,
  walletStore,
} from '@tests/unit/psbt-signing-wallet';
import { openWindow } from '@tests/unit/scrolled-window';
import { givePagesTime } from '@tests/unit/whole-page';
import { useField } from 'formik';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { SendOrder } from '@shared/cat21/send-order';
import { InternalMethods } from '@shared/message-types';
import { RouteUrls } from '@shared/route-urls';

import { cleanScan, coin } from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import { useOnChangeAccount } from '@app/routes/hooks/use-on-change-account';

import { SendBitcoinAssetContainer } from '../../family/bitcoin/components/send-bitcoin-asset-container';
import { BtcChooseFee } from './btc-choose-fee';
import { BtcSendForm } from './btc-send-form';
import { BtcSendFormConfirmation } from './btc-send-form-confirmation';

const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
function addressOf(publicKey: Uint8Array) {
  return btc.p2wpkh(publicKey).address ?? '';
}

function coinOf(accountIndex: number, value: number) {
  const key = accountIndex === 0 ? segwitKey : secondAccountKeys.segwit;
  return {
    ...coin(String(accountIndex + 1), addressOf(key.publicKey), value),
    path: `m/84'/0'/${accountIndex}'/0/0`,
    keyOrigin: `${fingerprint}/84'/0'/${accountIndex}'/0/0`,
  };
}
const COINS = [coinOf(0, 100_000), coinOf(1, 900_000)];

vi.mock('@app/query/bitcoin/utxos/utxos.hooks', async () => {
  const { useCurrentAccountId } = await import('@app/store/accounts/account');
  function useCoins() {
    const { accountIndex } = useCurrentAccountId();
    return {
      coinState: { state: 'known' },
      utxos: { available: [COINS[accountIndex]], unchecked: [] },
      isReading: false,
      refetchUtxos: () => Promise.resolve(),
      readAgain: () => Promise.resolve(),
    };
  }
  return { useCurrentNativeSegwitUtxos: useCoins, useCurrentUtxos: useCoins };
});
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', async () => {
  const { useCurrentAccountId } = await import('@app/store/accounts/account');
  const { createBtcBalance, createMoney } = await import('@leather.io/utils');
  return {
    useCurrentBtcBalance() {
      const { accountIndex } = useCurrentAccountId();
      return {
        state: 'known',
        btc: createBtcBalance(createMoney(COINS[accountIndex].value, 'BTC')),
      };
    },
  };
});
vi.mock('@app/features/plain-send-coins/classify-coin', () => ({
  classifyOutpointAt: () => Promise.resolve(cleanScan),
}));
const RATES = { low: { rate: 1 }, standard: { rate: 2 }, high: { rate: 3 } };
vi.mock('@app/query/bitcoin/fees/current-fee-rates', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCurrentFeeRates: () => ({
    rates: RATES,
    lastRates: RATES,
    isLoading: false,
    isUnknown: false,
  }),
  useFeeRatesAtClick: () => ({ peek: () => RATES, readNow: () => RATES }),
}));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => null,
}));
vi.mock('@app/common/validation/forms/compliance-validators', async () => {
  const yup = await import('yup');
  return { complianceValidator: () => yup.string() };
});
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/services/accounts/use-account-request', () => ({ useAccountRequest: () => ({}) }));
vi.mock('@app/features/toasts/use-toast', async importOriginal => ({
  ...(await importOriginal<object>()),
  useToast: () => ({ keep: () => undefined, endKept: () => undefined }),
}));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));
vi.mock('../../components/send-fiat-value', () => ({ SendFiatValue: () => null }));
// The field with the names and the list of the own accounts has specs of its own.
vi.mock('../../family/bitcoin/components/bitcoin-recipient-field', () => ({
  TransferRecipientField() {
    const [field] = useField('recipient');
    return <input aria-label="Recipient" {...field} />;
  },
}));
vi.mock('@app/query/bitcoin/transaction/use-check-taproot-utxos', () => ({
  useCheckTaprootUtxos: () => ({ checkIfInputsIncludeTaproot: () => Promise.resolve(false) }),
}));
vi.mock('@app/common/persistence', () => ({
  queryClient: { invalidateQueries: () => Promise.resolve() },
}));
/** What was handed to the service worker, and how often a signature was begun. */
const done = vi.hoisted(() => ({ orders: new Array<SendOrder>(), signatures: 0 }));
vi.mock('@shared/cat21/send-messages', async importOriginal => ({
  ...(await importOriginal<object>()),
  askTouchedAmong: () => Promise.resolve({ held: new Map(), freed: new Set() }),
  askOpenSends: () => Promise.resolve([]),
  askTriesTo: () => Promise.resolve({ open: [], ended: [] }),
  sendOverPort(_connect: unknown, order: SendOrder) {
    done.orders.push(order);
    return Promise.resolve('ab'.repeat(32));
  },
}));
vi.mock('@app/common/assert-signing-own-wallet', () => ({
  assertSigningOwnWallet() {
    done.signatures += 1;
    return Promise.resolve();
  },
  assertSignedForOwnWallet: () => Promise.resolve(),
}));

givePagesTime();

type Listener = (message: unknown) => void;
let pages: Listener[];
let store: ReturnType<typeof walletStore>;

beforeEach(() => {
  openWindow();
  pages = [];
  done.orders = [];
  done.signatures = 0;
  store = walletStore();
  vi.stubGlobal('chrome', {
    runtime: { onMessage: { addListener: (listener: Listener) => pages.push(listener) } },
    storage: { onChanged: { addListener: () => undefined, removeListener: () => undefined } },
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {
        return undefined;
      }
      disconnect() {
        return undefined;
      }
    }
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** What the container of every page does with the message of another window. */
function Page() {
  useOnChangeAccount(() => store.dispatch(switchToSecondAccount));
  return (
    <Routes>
      <Route element={<SendBitcoinAssetContainer />}>
        <Route path="/send/btc" element={<BtcSendForm />} />
        <Route path={RouteUrls.SendBtcChooseFee} element={<BtcChooseFee />} />
        <Route
          path={RouteUrls.SendBtcConfirmation}
          element={
            <>
              <Reviewed />
              <BtcSendFormConfirmation />
            </>
          }
        />
      </Route>
      <Route path={RouteUrls.SentBtcTxSummary} element={<p>The page of a sent transaction</p>} />
    </Routes>
  );
}
function Reviewed() {
  return <output data-testid="reviewed">{JSON.stringify(useLocation().state)}</output>;
}

function openForm(state?: object) {
  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <RadixTooltip.Provider>
          <MemoryRouter initialEntries={[{ pathname: '/send/btc', state }]}>
            <Page />
          </MemoryRouter>
        </RadixTooltip.Provider>
      </QueryClientProvider>
    </Provider>
  );
}

/** Another window of the wallet makes the second account the active one. */
function anotherWindowSwitches() {
  const payload = { fingerprint, accountIndex: 1 };
  act(() => pages.forEach(hear => hear({ method: InternalMethods.AccountChanged, payload })));
}
function amount() {
  return screen.getByTestId<HTMLInputElement>(SendCryptoAssetSelectors.AmountFieldInput).value;
}
function recipient() {
  return screen.getByLabelText<HTMLInputElement>('Recipient').value;
}

/** The fee page takes no click before it knows about earlier transactions. */
async function chooseHighFee() {
  const high = await screen.findByText(/High/u);
  await waitFor(() => expect(high.closest('[inert]')).toBeNull());
  fireEvent.click(high);
}

async function chooseSendAll() {
  openForm();
  fireEvent.change(screen.getByLabelText('Recipient'), { target: { value: RECIPIENT } });
  fireEvent.click(await screen.findByTestId(SendCryptoAssetSelectors.SendMaxBtn));
  await waitFor(() => expect(amount()).toMatch(/^0\.0009/u));
}

it('the form keeps the recipient for another account, and neither "send all" nor its amount', async () => {
  await chooseSendAll();
  anotherWindowSwitches();
  await screen.findByText('Send max');
  expect({ recipient: recipient(), amount: amount() }).toEqual({
    recipient: RECIPIENT,
    amount: '',
  });
});

it('the form that comes back with "send all" keeps it for its own account alone', async () => {
  openForm({ recipient: RECIPIENT, amount: '0.0009', isSendingMax: true });
  await screen.findByText('Sending max');
  await waitFor(() => expect(amount()).toMatch(/^0\.0009\d/u));
  anotherWindowSwitches();
  await screen.findByText('Send max');
  expect({ recipient: recipient(), amount: amount() }).toEqual({
    recipient: RECIPIENT,
    amount: '',
  });
});

it('the form keeps a typed amount for another account and for another network', async () => {
  openForm();
  fireEvent.change(screen.getByLabelText('Recipient'), { target: { value: RECIPIENT } });
  const typed = await screen.findByTestId(SendCryptoAssetSelectors.AmountFieldInput);
  fireEvent.change(typed, { target: { value: '0.0002' } });
  anotherWindowSwitches();
  act(() => void store.dispatch(switchToTestnet4));
  await waitFor(() =>
    expect({ recipient: recipient(), amount: amount() }).toEqual({
      recipient: RECIPIENT,
      amount: '0.0002',
    })
  );
});

const others = [
  ['account', switchToSecondAccount],
  ['network', switchToTestnet4],
] as const;

function reviewed(): { tx: string; fee: number; madeFor: unknown } {
  return JSON.parse(screen.getByTestId('reviewed').textContent ?? '');
}
/** What a transaction spends and pays. */
function contentOf(rawTx: string) {
  const tx = btc.Transaction.fromRaw(hexToBytes(rawTx));
  return {
    inputs: Array.from({ length: tx.inputsLength }, (_, at) => {
      const { txid, index } = tx.getInput(at);
      return `${bytesToHex(txid ?? new Uint8Array())}:${index}`;
    }),
    outputs: Array.from({ length: tx.outputsLength }, (_, at) => {
      const { script, amount } = tx.getOutput(at);
      const address = btc.Address().encode(btc.OutScript.decode(script ?? new Uint8Array()));
      return { address, sats: Number(amount) };
    }),
  };
}
/** All of the first account's coin and nothing else, to the recipient. */
function allOfTheFirstAccount(fee: number) {
  const [{ txid, vout, value }] = COINS;
  return {
    inputs: [`${txid}:${vout}`],
    outputs: [{ address: RECIPIENT, sats: value - fee }],
  };
}
const FIRST = { accountId: `${fingerprint}:0`, networkId: 'mainnet' };

it.each(others)(
  'the fee page offers and signs nothing on another %s, and goes on back on its own',
  async (_name, change) => {
    await chooseSendAll();
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn));
    await screen.findByText(/High/u);
    act(() => void store.dispatch(change));
    await screen.findByText(/^The wallet is on another account or network now/u);
    expect(screen.queryByText(/High/u)).toBeNull();
    expect(screen.queryByTestId('reviewed')).toBeNull();
    expect(done).toEqual({ orders: [], signatures: 0 });

    act(() => void store.dispatch(switchBack));
    await chooseHighFee();
    await screen.findByTestId('reviewed');
    expect(done.signatures).toBe(1);
    const { tx, fee, madeFor } = reviewed();
    expect(madeFor).toEqual(FIRST);
    expect(contentOf(tx)).toEqual(allOfTheFirstAccount(fee));
  }
);

it.each(
  others.flatMap(([name, change]) => [0, 11].map(minutes => [name, minutes, change] as const))
)(
  'the review page neither sends nor signs on another %s after %i minutes, and sends its own back there',
  async (_name, minutes, change) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await chooseSendAll();
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn));
    await chooseHighFee();
    await screen.findByTestId('reviewed');
    const before = reviewed();
    function button() {
      return screen.getByTestId<HTMLButtonElement>(SharedComponentsSelectors.InfoCardButton);
    }
    async function press() {
      await act(async () => {
        fireEvent.pointerDown(button());
        fireEvent.click(button());
        await Promise.resolve();
      });
    }
    await waitFor(() => expect(button().disabled).toBe(false));

    vi.setSystemTime(Date.now() + minutes * 60_000);
    act(() => void store.dispatch(change));
    expect(button().disabled).toBe(true);
    await press();
    expect(done).toEqual({ orders: [], signatures: 1 });
    expect(reviewed()).toEqual(before);

    act(() => void store.dispatch(switchBack));
    await waitFor(() => expect(button().disabled).toBe(false));
    await press();
    await waitFor(() => expect(done.orders).toHaveLength(1));
    const [order] = done.orders;
    expect(order).toMatchObject(FIRST);
    expect(contentOf(order.rawTx)).toEqual(allOfTheFirstAccount(before.fee));
    await screen.findByText('The page of a sent transaction');
  }
);

it('a new send after the fee page has the recipient, and neither "send all" nor its amount', async () => {
  await chooseSendAll();
  fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn));
  await screen.findByText(/High/u);
  anotherWindowSwitches();
  fireEvent.click(await screen.findByRole('button', { name: 'Start again' }));
  await screen.findByText('Send max');
  expect({ recipient: recipient(), amount: amount() }).toEqual({
    recipient: RECIPIENT,
    amount: '',
  });
});
