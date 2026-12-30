// @vitest-environment jsdom
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { rowsOfInfoCard } from '@tests/unit/info-card-rows';
import { openWindow } from '@tests/unit/scrolled-window';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type MarketData, createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { SendRefusedError } from '@shared/cat21/send-refusals';
import type { OwnerChange } from '@shared/cat21/signed-for';
import { RouteUrls } from '@shared/route-urls';

import { BtcSentSummary } from '@app/pages/send/sent-summary/btc-sent-summary';

import { BtcSendFormConfirmation } from './btc-send-form-confirmation';

/* HACK -- Cat21: the BTC send confirmation shows the amount without a fiat
   value when no BTC price is known (FAMILY_UX money format), never $0.00.
   The price hook, the transaction decoding, the coins, the broadcast, the
   navigation and the page header are mocked as the page's collaborators. */

const price = vi.hoisted(() => {
  const stub: { current: MarketData | null } = { current: null };
  return stub;
});

vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => price.current,
}));
const paid = vi.hoisted(() => ({ sats: 10_000n, mode: 'mainnet' }));
vi.mock('@app/features/psbt-signer/hooks/use-signing-network', () => ({
  useSigningNetwork: () => ({ mode: paid.mode }),
}));
// A transfer of 10 000 sats; decoding loads the signing libraries, which jsdom cannot run.
vi.mock('@leather.io/bitcoin', () => ({
  decodeBitcoinTx: () => ({
    inputs: [{ txid: new Uint8Array(32).fill(0xab), index: 3 }],
    outputs: [{ amount: paid.sats }],
  }),
}));
vi.mock('@scure/btc-signer', () => ({
  Transaction: { fromRaw: () => ({ hex: 'aa' }) },
}));
const coins = vi.hoisted(() => ({ refetch: vi.fn() }));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ refetchUtxos: coins.refetch }),
}));
const touched = vi.hoisted(() => vi.fn());
vi.mock('@shared/cat21/send-messages', () => ({
  askTouchedAmong: (_connect: unknown, outpoints: string[]) => touched(outpoints),
}));
// Its own spec covers what it finds.
const earlier = vi.hoisted(() => ({
  asked: vi.fn(),
  spendTick: vi.fn(),
  current: { found: 'none', isTickNeeded: false, isTicked: false, holdsSend: false },
}));
vi.mock('@app/query/bitcoin/transaction/use-earlier-tries', () => ({
  useEarlierTries(args: unknown) {
    earlier.asked(args);
    return { ...earlier.current, spendTick: earlier.spendTick, onTick: vi.fn() };
  },
}));
const broadcast = vi.hoisted(() => vi.fn());
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: broadcast }),
}));
// Tells a result once this page is gone; its own spec covers it.
const sentFrom = vi.hoisted(() => vi.fn());
vi.mock('@app/routes/hooks/use-send-result', () => ({
  useSendResult: () => ({ sentFrom, tellLate: () => false }),
}));
const toErrorPage = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/use-send-form-navigate', () => ({
  useSendFormNavigate: () => ({ toErrorPage }),
}));
// Calculates the send again; its own spec covers it.
const review = vi.hoisted(() => ({
  isHeld: false,
  change: null as OwnerChange | null,
  confirm: vi.fn(),
  press: vi.fn(),
  startAgain: vi.fn(),
  notSigned: null as string | null,
  closeNotSigned: vi.fn(),
  send: (): Promise<void> => Promise.resolve(),
}));
vi.mock('./use-confirm-reviewed-send', () => ({
  useConfirmReviewedSend(_reviewed: unknown, send: () => Promise<void>) {
    review.send = send;
    return {
      change: review.change,
      confirm: review.confirm,
      isHeld: review.isHeld,
      pressProps: (onPress: () => void) => ({ onClick: () => review.press(onPress) }),
      startAgain: review.startAgain,
      notSigned: review.notSigned,
      closeNotSigned: review.closeNotSigned,
    };
  },
}));
// Its own spec compares real transactions.
const asShown = vi.hoisted(() => vi.fn());
vi.mock('@app/pages/cat21-confirm/signed-as-shown', () => ({ assertPaymentAsShown: asShown }));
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
// Of the page after a send.
vi.mock('@app/common/hooks/use-bitcoin-explorer-link', () => ({
  useBitcoinExplorerLink: () => ({ handleOpenBitcoinTxLink: () => undefined }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({}) }));
vi.mock('@app/routes/hooks/use-send-outcome', () => ({
  useSendOutcome: () => ({ outcome: 'none' }),
}));

beforeEach(() => {
  sentFrom.mockReset().mockReturnValueOnce('the wallet at the click').mockReturnValue('later');
  review.change = null;
  coins.refetch.mockReset().mockResolvedValue(undefined);
  openWindow();
  Object.assign(paid, { sats: 10_000n, mode: 'mainnet' });
  earlier.asked.mockClear();
  earlier.spendTick.mockClear();
  earlier.current = { found: 'none', isTickNeeded: false, isTicked: false, holdsSend: false };
  asShown.mockReset();
  broadcast.mockReset();
  touched.mockReset().mockResolvedValue({ held: new Map(), freed: new Set() });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stateOf(droppedChange = 0, amount = '0.0001', isSendingMax = false) {
  return {
    tx: 'aa',
    fee: 500,
    unsignedTx: 'bb',
    psbt: 'cc',
    values: { recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', amount },
    isSendingMax,
    choice: { option: 'high' },
    calculatedAt: Date.now(),
    change: null,
    feeRate: 3.0123,
    droppedChange,
    time: '~10 min',
  };
}

/** The page has read what was signed with its coins before. */
function coinsRead() {
  return waitFor(() =>
    expect(screen.getByRole('button', { name: /Confirm and send/u })).toHaveProperty(
      'disabled',
      false
    )
  );
}

/** The page as the fee page opens it; without this it is one that was opened before. */
function FeePage() {
  const navigate = useNavigate();
  function open() {
    void navigate('/send/btc/confirm', { state: stateOf() });
  }
  return <button onClick={open}>Open the review</button>;
}
function renderFromFeePage() {
  const client = new QueryClient();
  function page() {
    return (
      <QueryClientProvider client={client}>
        <RadixTooltip.Provider>
          <MemoryRouter>
            <Routes>
              <Route path="/" element={<FeePage />} />
              <Route path="/send/btc/confirm" element={<BtcSendFormConfirmation />} />
              <Route path="*" element={null} />
            </Routes>
          </MemoryRouter>
        </RadixTooltip.Provider>
      </QueryClientProvider>
    );
  }
  const { rerender } = render(page());
  fireEvent.click(screen.getByText('Open the review'));
  return { renderAgain: () => rerender(page()) };
}

function renderConfirmation(droppedChange = 0, typedAmount = '0.0001', isSendingMax = false) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RadixTooltip.Provider>
        <MemoryRouter
          initialEntries={[
            {
              pathname: '/send/btc/confirm',
              state: stateOf(droppedChange, typedAmount, isSendingMax),
            },
          ]}
        >
          <BtcSendFormConfirmation />
        </MemoryRouter>
      </RadixTooltip.Provider>
    </QueryClientProvider>
  );
  return screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsAssetValue).textContent;
}

describe('BtcSendFormConfirmation', () => {
  it('shows the amount without a fiat value when no price is known', () => {
    price.current = null;
    const card = renderConfirmation();
    expect(card).toContain('10\u00a0000\u00a0sats');
    expect(card).not.toContain('$');
  });

  it('shows the fiat value of the amount at a known price', () => {
    // 59 273 USD per BTC, in cents: 10 000 sats are 5.93 USD.
    price.current = createMarketData(createMarketPair('BTC', 'USD'), createMoney(59273_00, 'USD'));
    expect(renderConfirmation()).toContain('$5.93');
  });

  function reviewText() {
    const { textContent } = screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetails);
    return textContent?.replace(/\s/gu, ' ') ?? '';
  }

  it('shows the fee as an amount that makes up the total, and the chosen rate below it', () => {
    renderConfirmation();
    const text = reviewText();
    expect(text).toContain('Total spend10 500 sats ($6.22)');
    expect(text).toContain('Sending10 000 sats ($5.93)');
    expect(text).toContain('Fee500 sats ($0.30)Chosen rate: 3.01 sat/vB');
    expect(text).not.toContain('too small to send back');
  });

  it('shows the amount the transaction pays, not the typed one', () => {
    expect(renderConfirmation(0, '0.0002')).toContain('10\u00a0000\u00a0sats');
    expect(reviewText()).toContain('Sending10 000 sats ($5.93)');
    expect(reviewText()).not.toContain('20 000');
  });

  it.each([true, false])(
    'takes no press while it is held, and hands every other one to its guard (%s)',
    async isHeld => {
      review.isHeld = isHeld;
      renderConfirmation();
      if (!isHeld) await coinsRead();
      const button = screen.getByRole<HTMLButtonElement>('button', { name: /Confirm and send/u });
      expect(button.disabled).toBe(isHeld);
      review.press.mockClear();
      fireEvent.click(button);
      expect(review.press).toHaveBeenCalledTimes(isHeld ? 0 : 1);
      expect(review.confirm).not.toHaveBeenCalled();
      for (const [onPress] of review.press.mock.calls) onPress();
      expect(review.confirm).toHaveBeenCalledTimes(isHeld ? 0 : 1);
      // What was ticked is for this click.
      expect(earlier.spendTick).toHaveBeenCalledTimes(isHeld ? 0 : 1);
      review.confirm.mockClear();
    }
  );

  const signedBefore =
    'This wallet already signed another transaction with this coin. Only one of the two can go through.';
  it.each([
    ['says before the button that its coin was signed for before', [`${'ab'.repeat(32)}:3`]],
    ['says nothing of a coin that was not', []],
  ])('%s, and waits for that', async (_, freed) => {
    review.isHeld = false;
    const read = Promise.withResolvers<unknown>();
    touched.mockReturnValue(read.promise);
    renderConfirmation();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: /Confirm and send/u });
    expect(button.disabled).toBe(true);
    expect(touched.mock.calls).toEqual([[[`${'ab'.repeat(32)}:3`]]]);
    read.resolve({ held: new Map(), freed: new Set(freed) });
    await waitFor(() => expect(button.disabled).toBe(false));
    const note = screen.queryByTestId(SharedComponentsSelectors.SignedBefore);
    expect(note?.textContent ?? null).toBe(freed.length ? signedBefore : null);
    if (note) expect(note.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it.each([true, false])(
    'says before the button that an earlier payment may have been sent (held: %s)',
    async holdsSend => {
      review.isHeld = false;
      earlier.current = {
        found: 'same-recipient',
        isTickNeeded: true,
        isTicked: !holdsSend,
        holdsSend,
      };
      renderConfirmation();
      await waitFor(() => expect(touched).toHaveBeenCalled());
      await act(() => Promise.resolve());
      const button = screen.getByRole<HTMLButtonElement>('button', { name: /Confirm and send/u });
      await waitFor(() => expect(button.disabled).toBe(holdsSend));
      const note = screen.getByTestId(SharedComponentsSelectors.EarlierTry);
      expect(note.textContent).toBe(
        'The transaction may have been sent. Check your activity before you try again.I know that this may be a second payment'
      );
      expect(note.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(earlier.asked).toHaveBeenLastCalledWith({
        recipients: ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'],
        next: 'payment',
        isPaused: false,
      });
    }
  );

  it('leaves the answer to the send when that cannot be read', async () => {
    review.isHeld = false;
    touched.mockRejectedValue(new Error('unreadable'));
    renderConfirmation();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: /Confirm and send/u });
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(screen.queryByTestId(SharedComponentsSelectors.SignedBefore)).toBeNull();
  });

  /** Sends the reviewed transaction, which ends with `error`. */
  async function sendEndsWith(error: Error) {
    review.isHeld = false;
    renderConfirmation();
    broadcast.mockImplementationOnce(({ onError }: { onError(e: Error): void }) => {
      onError(error);
      return Promise.resolve();
    });
    await act(() => review.send());
  }

  it('leads back to the fee page when the signature is from before a lock', async () => {
    toErrorPage.mockClear();
    review.startAgain.mockClear();
    await sendEndsWith(new SendRefusedError('locked'));
    expect(reviewText()).toContain(
      'The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.'
    );
    const send = screen.getByRole<HTMLButtonElement>('button', { name: /Confirm and send/u });
    expect(send.disabled).toBe(true);
    expect(toErrorPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(review.startAgain).toHaveBeenCalledTimes(1);
  });

  const NOTHING_SENT = {
    'account-changed': 'The wallet is on another account now, so nothing was sent. Start again.',
    'network-changed': 'The wallet is on another network now, so nothing was sent. Start again.',
  };
  const NOTHING_SIGNED =
    'The wallet is on another account or network now, so nothing was signed this time. Start again.';

  describe.each(['account-changed', 'network-changed'] as const)('%s', change => {
    it('takes the button away and leads to a new send, until the wallet is back', async () => {
      review.isHeld = false;
      review.startAgain.mockClear();
      const { renderAgain } = renderFromFeePage();
      await coinsRead();
      review.change = change;
      renderAgain();
      expect(reviewText()).toContain(NOTHING_SENT[change]);
      const button = screen.getByRole<HTMLButtonElement>('button', { name: /Confirm and send/u });
      expect(button.disabled).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
      expect(review.startAgain).toHaveBeenCalledOnce();
      review.change = null;
      renderAgain();
      expect(reviewText()).not.toContain('Start again');
      expect(button.disabled).toBe(false);
    });

    it('says only that nothing was signed on a page that may have sent it before', () => {
      review.change = change;
      renderConfirmation();
      expect(reviewText()).toContain(NOTHING_SIGNED);
      expect(reviewText()).not.toContain('nothing was sent');
    });

    it('says nothing of it while the transaction is under way, nor once it was sent', async () => {
      review.isHeld = false;
      const { renderAgain } = renderFromFeePage();
      await coinsRead();
      const answer = Promise.withResolvers<void>();
      let onSuccess: ((txid: string) => Promise<void>) | undefined;
      broadcast.mockImplementationOnce((args: { onSuccess(txid: string): Promise<void> }) => {
        onSuccess = args.onSuccess;
        return answer.promise;
      });
      let sending: Promise<void> | undefined;
      act(() => void (sending = review.send()));
      review.change = change;
      renderAgain();
      expect(reviewText()).not.toContain('Start again');
      // It is sent, and the page is still there while the coins are read.
      const refetched = Promise.withResolvers<void>();
      coins.refetch.mockReturnValueOnce(refetched.promise);
      await act(async () => {
        void onSuccess?.('ab'.repeat(32));
        answer.resolve();
        await sending;
      });
      expect(reviewText()).not.toContain('Start again');
      await act(async () => {
        refetched.resolve();
        await refetched.promise;
      });
    });

    it('says it too when the service worker saw it first', async () => {
      toErrorPage.mockClear();
      await sendEndsWith(new SendRefusedError(change));
      expect(reviewText()).toContain(NOTHING_SENT[change]);
      expect(toErrorPage).not.toHaveBeenCalled();
    });

    it('leaves an unclear try its own sentence', async () => {
      toErrorPage.mockClear();
      review.change = change;
      const error = new BroadcastOutcomeUnknownError('no answer');
      await sendEndsWith(error);
      expect(toErrorPage.mock.calls).toEqual([[error, 'the wallet at the click']]);
    });
  });

  it('says above the button why nothing was signed, until it is closed', () => {
    review.notSigned = 'why';
    renderConfirmation();
    review.notSigned = null;
    const notice = screen.getByRole('alert');
    expect(notice.textContent).toContain('why');
    const send = screen.getByRole('button', { name: /Confirm and send/u });
    expect(notice.compareDocumentPosition(send)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(review.closeNotSigned).toHaveBeenCalledOnce();
  });

  it.each([
    [false, 10_000],
    [true, null],
  ])('sends only what the page shows (send max: %s)', async (isSendingMax, amountSats) => {
    review.isHeld = false;
    renderConfirmation(0, '0.0001', isSendingMax);
    await act(() => review.send());
    expect(asShown.mock.calls).toEqual([
      [
        { tx: 'aa', psbt: 'cc' },
        {
          recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          amountSats,
          feeSats: 500,
          paymentAddress: 'own address',
          network: 'the network',
        },
      ],
    ]);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(asShown.mock.invocationCallOrder[0]).toBeLessThan(broadcast.mock.invocationCallOrder[0]);

    review.startAgain.mockClear();
    asShown.mockImplementation(() => {
      throw new Error('another one');
    });
    await act(() => review.send());
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(reviewText()).toContain(
      'The signed transaction is not what this page shows, so nothing was sent. Start again.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(review.startAgain).toHaveBeenCalledTimes(1);
  });

  it('shows any other end on the error page', async () => {
    toErrorPage.mockClear();
    const error = new SendRefusedError('coin-already-spent');
    await sendEndsWith(error);
    expect(toErrorPage.mock.calls).toEqual([[error, 'the wallet at the click']]);
    // Not read again: the wallet may be on another account or network by then.
    expect(sentFrom).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
  });

  it.each([
    [1, '1 sat (<$0.01)'],
    [293, '293 sats ($0.17)'],
  ])('says that %i sat(s) of change are part of the fee', (droppedChange, amount) => {
    renderConfirmation(droppedChange);
    expect(reviewText()).toContain(
      `This includes ${amount} of change that is too small to send back to you.`
    );
  });
});

describe('the amounts of a send in bitcoin, on its review and on the page after it', () => {
  function knowPrice(dollars: number | null) {
    price.current =
      dollars === null
        ? null
        : createMarketData(createMarketPair('BTC', 'USD'), createMoney(dollars * 100, 'USD'));
  }

  interface Sent {
    sats: bigint;
    isSendingMax?: boolean;
    mode?: string;
    dollars: number | null;
  }

  /** The amount at the top of the page that is open, with its value below it, and its rows. */
  function amountsOfPage() {
    const top = screen.getByTestId(SharedComponentsSelectors.InfoCardAssetValue).parentElement;
    const texts = [['', top?.textContent], ...rowsOfInfoCard()];
    return texts.map(row => row.map(text => (text ?? '').replaceAll('\u00a0', ' ').trim()));
  }

  /** The amounts on the review, and on the page that opens once it is sent. */
  async function amountsOf({ sats, isSendingMax = false, mode = 'mainnet', dollars }: Sent) {
    review.isHeld = false;
    Object.assign(paid, { sats, mode });
    knowPrice(dollars);
    broadcast.mockImplementationOnce((args: { onSuccess(txid: string): Promise<void> }) =>
      args.onSuccess('ab'.repeat(32))
    );
    const state = stateOf(0, '0.0001', isSendingMax);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RadixTooltip.Provider>
          <MemoryRouter initialEntries={[{ pathname: '/send/btc/confirm', state }]}>
            <Routes>
              <Route path="/send/btc/confirm" element={<BtcSendFormConfirmation />} />
              <Route path={RouteUrls.SentBtcTxSummary} element={<BtcSentSummary />} />
            </Routes>
          </MemoryRouter>
        </RadixTooltip.Provider>
      </QueryClientProvider>
    );
    await coinsRead();
    const reviewed = amountsOfPage();
    await act(() => review.send());
    expect(screen.queryByRole('button', { name: /Confirm and send/u })).toBeNull();
    return { reviewed, sent: amountsOfPage() };
  }

  const time = '~10 min';
  function bothPages(amounts: string[][]) {
    return {
      reviewed: [...amounts, ['Estimated confirmation time', time]],
      sent: [...amounts, ['Arrives in', time]],
    };
  }

  it.each([false, true])(
    'are in sats with their value in dollars, the same on both pages (send max: %s)',
    async isSendingMax => {
      expect(await amountsOf({ sats: 10_000n, isSendingMax, dollars: 59_273 })).toEqual(
        bothPages([
          ['', '10 000 sats~ $5.93 USD'],
          ['Total spend', '10 500 sats ($6.22)'],
          ['Sending', '10 000 sats ($5.93)'],
          // What the transaction pays, on the page after it too, not its rate.
          ['Fee', '500 sats ($0.30)'],
        ])
      );
    }
  );

  it('are in bitcoin from 0.01 BTC on, and the fee beside them in sats', async () => {
    expect(await amountsOf({ sats: 8_400_000n, dollars: 59_273 })).toEqual(
      bothPages([
        ['', '0.08400000 BTC~ $4,978.93 USD'],
        ['Total spend', '0.08400500 BTC ($4,979.23)'],
        ['Sending', '0.08400000 BTC ($4,978.93)'],
        ['Fee', '500 sats ($0.30)'],
      ])
    );
  });

  it.each([
    ['without a price', { dollars: null }],
    ['on testnet', { mode: 'testnet', dollars: 59_273 }],
    ['on signet', { mode: 'signet', dollars: 59_273 }],
  ])('have no value in dollars %s', async (_, given) => {
    expect(await amountsOf({ sats: 10_000n, ...given })).toEqual(
      bothPages([
        ['', '10 000 sats'],
        ['Total spend', '10 500 sats'],
        ['Sending', '10 000 sats'],
        ['Fee', '500 sats'],
      ])
    );
  });

  it('keep every digit above 2^53', async () => {
    expect(await amountsOf({ sats: 2n ** 53n + 1n, dollars: null })).toEqual(
      bothPages([
        ['', '90 071 992.54740993 BTC'],
        ['Total spend', '90 071 992.54741493 BTC'],
        ['Sending', '90 071 992.54740993 BTC'],
        ['Fee', '500 sats'],
      ])
    );
  });
});
