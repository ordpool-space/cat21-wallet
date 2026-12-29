// @vitest-environment jsdom
import { MemoryRouter, useNavigate } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { openWindow, scrollToEnd, scrollUp, setContentHeight } from '@tests/unit/scrolled-window';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type MarketData, createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { SendRefusedError } from '@shared/cat21/send-refusals';

import type { ReviewedSend } from '../../hooks/use-send-form-navigate';
import { BtcSendFormConfirmation } from './btc-send-form-confirmation';

/**
 * When the button of the review page turns on: once the end of the page was in the
 * window, and a second after that. The page and its button are real; the coins, the
 * rates, the signer, the network and the navigation are mocked.
 */
const mocks = vi.hoisted(() => ({
  price: { current: null as MarketData | null },
  broadcast: vi.fn(),
  touched: vi.fn(),
  earlier: 'none',
}));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => mocks.price.current,
}));
vi.mock('@app/features/psbt-signer/hooks/use-signing-network', () => ({
  useSigningNetwork: () => ({ mode: 'mainnet' }),
}));
vi.mock('@leather.io/bitcoin', () => ({
  decodeBitcoinTx: () => ({
    inputs: [{ txid: new Uint8Array(32).fill(0xab), index: 3 }],
    outputs: [{ amount: 10_000n }],
  }),
}));
vi.mock('@scure/btc-signer', () => ({ Transaction: { fromRaw: () => ({ hex: 'aa' }) } }));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ refetchUtxos: () => Promise.resolve() }),
}));
vi.mock('@shared/cat21/send-messages', () => ({
  askTouchedAmong: (_connect: unknown, outpoints: string[]) => mocks.touched(outpoints),
}));
vi.mock('@app/query/bitcoin/transaction/use-earlier-tries', () => ({
  useEarlierTries: () => ({ found: mocks.earlier, holdsSend: false, spendTick: vi.fn() }),
}));
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: mocks.broadcast }),
}));
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({ spendable: [], status: 'ready' }),
}));
vi.mock('@app/common/use-wallet-type', () => ({ useWalletType: () => ({}) }));
vi.mock('@app/query/bitcoin/fees/current-fee-rates', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCurrentFeeRates: () => ({}),
  useFeeRatesAtClick: () => ({ peek: () => null }),
}));
vi.mock('./use-btc-send-transaction', () => ({
  useBtcSendTransaction: () => ({ closeNotSigned: vi.fn(), notSigned: null }),
}));
vi.mock('../../hooks/use-send-form-navigate', () => ({ useSendFormNavigate: () => ({}) }));
// Its own spec compares real transactions.
vi.mock('@app/pages/cat21-confirm/signed-as-shown', () => ({ assertPaymentAsShown: vi.fn() }));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitIndexZeroPayer: () => ({ address: 'own address' }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin-keychain', () => ({
  useBitcoinScureLibNetworkConfig: () => 'the network',
}));
vi.mock('@app/common/persistence', () => ({ queryClient: { invalidateQueries: vi.fn() } }));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@app/components/address-displayer/form-address-displayer', () => ({
  FormAddressDisplayer: () => null,
}));

// The wallet stays the one the send was made for, and the page is there when it is told.
vi.mock('@app/common/made-for', () => ({
  useMadeFor: () => ({ accountId: 'aabbccdd:0', networkId: 'mainnet' }),
}));
vi.mock('@app/routes/hooks/use-send-result', () => ({
  useSendResult: () => ({ sentFrom: () => null, tellLate: () => false }),
}));

const sentence = 'Scroll down to see the whole transaction.';
const reviewed: ReviewedSend = {
  tx: 'aa',
  unsignedTx: 'bb',
  psbt: 'cc',
  values: {
    amount: '0.0001',
    recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    fee: '',
    feeCurrency: 'BTC',
    feeType: '',
    memo: '',
    symbol: 'BTC',
  },
  isSendingMax: false,
  fee: 500,
  droppedChange: 0,
  feeRate: 3,
  choice: { option: 'high' },
  calculatedAt: 0,
  change: null,
  time: '~10 min',
  madeFor: { accountId: 'aabbccdd:0', networkId: 'mainnet' },
};

/** The page, and a way to show another reviewed send in its place. */
function open() {
  let navigate: ReturnType<typeof useNavigate>;
  function Page() {
    navigate = useNavigate();
    return <BtcSendFormConfirmation />;
  }
  function state() {
    return { ...reviewed, calculatedAt: Date.now() };
  }
  const client = new QueryClient();
  function page() {
    return (
      <QueryClientProvider client={client}>
        <RadixTooltip.Provider>
          <MemoryRouter initialEntries={[{ pathname: '/', state: state() }]}>
            <Page />
          </MemoryRouter>
        </RadixTooltip.Provider>
      </QueryClientProvider>
    );
  }
  const { rerender } = render(page());
  return {
    show: (next: Partial<ReviewedSend>) =>
      act(() => void navigate('/', { state: { ...state(), ...next }, replace: true })),
    again: () => rerender(page()),
  };
}
function button() {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm and send transaction' });
}
function pass(ms: number) {
  return act(() => vi.advanceTimersByTimeAsync(ms));
}
/** Why the button is off, by what a screen reader reads with it. */
function reason() {
  const id = button().getAttribute('aria-describedby');
  return id === null ? null : document.getElementById(id)?.textContent;
}
/** The page is open, its coins are read, and its end is out of the window. */
async function openUnseen() {
  const page = open();
  await pass(10);
  return page;
}
async function openLive() {
  const page = await openUnseen();
  act(scrollToEnd);
  await pass(1_000);
  expect(button().disabled).toBe(false);
  openWindow({ isInView: false });
  return page;
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.price.current = null;
  mocks.earlier = 'none';
  mocks.touched.mockReset().mockResolvedValue({ held: new Map(), freed: new Set() });
  mocks.broadcast.mockReset().mockResolvedValue(undefined);
  openWindow({ isInView: false });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the button of the send review', () => {
  it('waits for the end of the page however long it is open, and a second after it', async () => {
    await openUnseen();
    await pass(5_000);
    expect(button().disabled).toBe(true);
    expect(reason()).toBe(sentence);
    act(scrollToEnd);
    expect(reason()).toBeNull();
    expect(screen.queryByText(sentence)).toBeNull();
    await pass(999);
    fireEvent.click(button(), { detail: 1 });
    expect(button().disabled).toBe(true);
    expect(mocks.broadcast).not.toHaveBeenCalled();
    await pass(1);
    expect(button().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(button(), { detail: 1 });
      await Promise.resolve();
    });
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
  });

  it('waits for the second alone when all of the page is in the window', async () => {
    openWindow();
    open();
    await pass(10);
    expect(reason()).toBeNull();
    await pass(989);
    expect(button().disabled).toBe(true);
    await pass(11);
    expect(button().disabled).toBe(false);
  });

  it('gives no reason of its own while the coins are read', async () => {
    mocks.touched.mockReturnValue(new Promise(() => undefined));
    await openUnseen();
    expect(button().disabled).toBe(true);
    expect(reason()).toBeNull();
    expect(screen.queryByText(sentence)).toBeNull();
  });

  it('leaves the word to the refusal of the send', async () => {
    mocks.broadcast.mockImplementationOnce(({ onError }: { onError(e: Error): void }) => {
      onError(new SendRefusedError('locked'));
      return Promise.resolve();
    });
    const { again } = await openLive();
    await act(async () => {
      fireEvent.click(button(), { detail: 1 });
      await Promise.resolve();
    });
    const end = screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsEnd);
    act(() => setContentHeight(end, 900));
    again();
    expect(button().disabled).toBe(true);
    expect(reason()).toBeNull();
    expect(screen.getByRole('button', { name: 'Start again' })).toBeTruthy();
  });

  const values = { ...reviewed.values, recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' };
  const others: [string, Partial<ReviewedSend>][] = [
    ['transaction', { tx: 'cc' }],
    ['recipient', { values }],
    ['fee', { fee: 600 }],
    ['rate', { feeRate: 4 }],
    ['change in the fee', { droppedChange: 7 }],
    ['notice', { change: 'rates' }],
  ];
  it.each(others)('waits again for the end below another %s', async (_, next) => {
    const { show } = await openLive();
    show(next);
    expect(button().disabled).toBe(true);
    expect(reason()).toBe(sentence);
    act(scrollToEnd);
    await pass(1_000);
    expect(button().disabled).toBe(false);
  });

  it('waits again for the end below a notice of an earlier transaction that comes later', async () => {
    const { again } = await openLive();
    mocks.earlier = 'elsewhere';
    again();
    expect(button().disabled).toBe(true);
    expect(reason()).toBe(sentence);
    act(scrollToEnd);
    await pass(1_000);
    expect(button().disabled).toBe(false);
  });

  it('waits again below another address, however high the review is', async () => {
    const { show } = await openUnseen();
    const end = screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsEnd);
    act(() => setContentHeight(end, 300));
    act(scrollToEnd);
    await pass(1_000);
    act(scrollUp);
    expect(button().disabled).toBe(false);
    show({ values });
    // The end is the same element at the same height, so the other address alone counts.
    expect(screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsEnd)).toBe(end);
    expect(end.offsetTop).toBe(300);
    expect(button().disabled).toBe(true);
    expect(reason()).toBe(sentence);
  });

  it.each(others)('does not wait for the end in view below another %s', async (_, next) => {
    const { show } = await openLive();
    openWindow();
    show(next);
    expect(reason()).toBeNull();
    await pass(1_000);
    expect(button().disabled).toBe(false);
  });

  it('stays on when a price arrives, whose line has its height before', async () => {
    const { show } = await openLive();
    const card = screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsAssetValue);
    function linesOfCard() {
      return card.querySelectorAll('h1, span').length;
    }
    const lines = linesOfCard();
    mocks.price.current = createMarketData(
      createMarketPair('BTC', 'USD'),
      createMoney(59273_00, 'USD')
    );
    show({});
    expect(card.textContent).toContain('$5.93');
    expect(linesOfCard()).toBe(lines);
    expect(button().disabled).toBe(false);
  });

  it.each([
    ['waits again when lines push the end out of view', 320, true],
    ['stays on when no line came', 300, false],
  ])('%s', async (_, height, isOff) => {
    await openUnseen();
    const end = screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsEnd);
    act(() => setContentHeight(end, 300));
    act(scrollToEnd);
    await pass(1_000);
    openWindow({ isInView: false });
    act(() => setContentHeight(end, height));
    expect(button().disabled).toBe(isOff);
    expect(reason()).toBe(isOff ? sentence : null);
  });

  it('has the button below the review, not over it, and the end after the last line', async () => {
    await openUnseen();
    const region = screen.getByRole('region', { name: 'Transaction' });
    expect(region.tabIndex).toBe(0);
    expect(region.style.marginBottom).toBe('0px');
    // The card ends with the window, so what its footer needs is taken from the review.
    expect(region.style.maxHeight).toBe('none');
    expect(region.style.minHeight).toBe('160px');
    expect(region.parentElement?.style.maxHeight).toBe('calc(100vh - 72px)');
    const end = screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsEnd);
    const last = screen.getByText('~10 min');
    expect(last.compareDocumentPosition(end)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(region.contains(end)).toBe(true);
    const details = screen.getByTestId(SharedComponentsSelectors.InfoCardButton);
    expect(region.contains(details)).toBe(false);
  });
});
