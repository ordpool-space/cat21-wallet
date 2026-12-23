// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type MarketData, createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { SendRefusedError } from '@shared/cat21/send-refusals';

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
// A transfer of 10 000 sats; decoding loads the signing libraries, which jsdom cannot run.
vi.mock('@leather.io/bitcoin', () => ({
  decodeBitcoinTx: () => ({ inputs: [], outputs: [{ amount: 10_000n }] }),
}));
vi.mock('@scure/btc-signer', () => ({
  Transaction: { fromRaw: () => ({ hex: 'aa' }) },
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ refetchUtxos: () => Promise.resolve() }),
}));
const broadcast = vi.hoisted(() => vi.fn());
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: broadcast }),
}));
const toErrorPage = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/use-send-form-navigate', () => ({
  useSendFormNavigate: () => ({ toErrorPage }),
}));
// Calculates the send again; its own spec covers it.
const review = vi.hoisted(() => ({
  isHeld: false,
  confirm: vi.fn(),
  press: vi.fn(),
  startAgain: vi.fn(),
  send: (): Promise<void> => Promise.resolve(),
}));
vi.mock('./use-confirm-reviewed-send', () => ({
  useConfirmReviewedSend(_reviewed: unknown, send: () => Promise<void>) {
    review.send = send;
    return {
      confirm: review.confirm,
      isHeld: review.isHeld,
      pressProps: (onPress: () => void) => ({ onClick: () => review.press(onPress) }),
      startAgain: review.startAgain,
    };
  },
}));
vi.mock('@app/common/persistence', () => ({ queryClient: { invalidateQueries: vi.fn() } }));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@app/components/address-displayer/form-address-displayer', () => ({
  FormAddressDisplayer: () => null,
}));

afterEach(cleanup);

function renderConfirmation(droppedChange = 0) {
  render(
    <RadixTooltip.Provider>
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/send/btc/confirm',
            state: {
              tx: 'aa',
              fee: 500,
              unsignedTx: 'bb',
              values: {
                recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
                amount: '0.0001',
              },
              isSendingMax: false,
              choice: { option: 'high' },
              calculatedAt: Date.now(),
              change: null,
              feeRate: 3.0123,
              droppedChange,
              time: '~10 min',
            },
          },
        ]}
      >
        <BtcSendFormConfirmation />
      </MemoryRouter>
    </RadixTooltip.Provider>
  );
  return screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsAssetValue).textContent;
}

describe('BtcSendFormConfirmation', () => {
  it('shows the amount without a fiat value when no price is known', () => {
    price.current = null;
    const card = renderConfirmation();
    expect(card).toContain('0.0001');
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
    expect(text).toContain('Total spend0.00010500 BTC');
    expect(text).toContain('Sending0.00010000 BTC');
    expect(text).toContain('Fee0.00000500 BTCChosen rate: 3.01 sat/vB');
    expect(text).not.toContain('too small to send back');
  });

  it.each([true, false])(
    'takes no press while it is held, and hands every other one to its guard (%s)',
    isHeld => {
      review.isHeld = isHeld;
      renderConfirmation();
      const button = screen.getByRole<HTMLButtonElement>('button', { name: /Confirm and send/u });
      expect(button.disabled).toBe(isHeld);
      review.press.mockClear();
      fireEvent.click(button);
      expect(review.press.mock.calls).toEqual(isHeld ? [] : [[review.confirm]]);
      expect(review.confirm).not.toHaveBeenCalled();
    }
  );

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

  it('shows any other end on the error page', async () => {
    toErrorPage.mockClear();
    const error = new SendRefusedError('coin-already-spent');
    await sendEndsWith(error);
    expect(toErrorPage.mock.calls).toEqual([[error]]);
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
  });

  it.each([
    [1, '1 sat'],
    [293, '293 sats'],
  ])('says that %i sat(s) of change are part of the fee', (droppedChange, amount) => {
    renderConfirmation(droppedChange);
    expect(reviewText()).toContain(
      `This includes ${amount} of change that is too small to send back to you.`
    );
  });
});
