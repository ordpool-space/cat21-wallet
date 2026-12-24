// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MadeFor } from '@shared/cat21/signed-for';

import type { ReviewedSend } from '../../hooks/use-send-form-navigate';
import { useConfirmReviewedSend } from './use-confirm-reviewed-send';

/**
 * What the button of the review page does with a fee of any age. The builder
 * and the signer, the coins, the fee rates and the navigation are mocked: a
 * build answers the coins and the rate it was made with.
 */
const MINUTE = 60_000;
const START = new Date('2026-12-22T12:00:00Z').getTime();

interface Wallet {
  coins: { spendable: string; status: string };
  highRate: number;
  /** The standard rate; null while the last answer is too old. */
  rates: { rate: number } | null;
  wallet: 'software' | 'ledger';
  isCovered: boolean;
  isSigned: boolean;
  /** The account and the network that are set. */
  owner: MadeFor;
}
const mocks = vi.hoisted(() => {
  const wallet: Wallet = {
    coins: { spendable: 'coins', status: 'ready' },
    highRate: 3,
    rates: { rate: 2 },
    wallet: 'software',
    isCovered: true,
    isSigned: true,
    owner: { accountId: 'aabbccdd:0', networkId: 'mainnet' },
  };
  return {
    ...wallet,
    sign: vi.fn(),
    toNewSend: vi.fn(),
    toFeePage: vi.fn(),
    toReview: vi.fn(),
    closeNotSigned: vi.fn(),
  };
});
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => mocks.coins,
}));
vi.mock('@app/common/use-wallet-type', () => ({
  useWalletType: () => ({
    whenWallet: (answers: Record<string, unknown>) => answers[mocks.wallet],
  }),
}));
vi.mock('@app/query/bitcoin/fees/current-fee-rates', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCurrentFeeRates: () => ({}),
  useFeeRatesAtClick: () => ({
    peek: () =>
      mocks.rates && { low: { rate: 1 }, standard: mocks.rates, high: { rate: mocks.highRate } },
  }),
}));
vi.mock('@app/common/made-for', () => ({ useMadeFor: () => mocks.owner }));
vi.mock('../../hooks/use-send-form-navigate', () => ({
  useSendFormNavigate: () => ({
    toChooseTransactionFee: mocks.toFeePage,
    toConfirmAndSignBtcTransaction: mocks.toReview,
    toNewSend: mocks.toNewSend,
  }),
}));
vi.mock('./use-btc-send-transaction', () => ({
  useBtcSendTransaction: ({ utxos }: { utxos: string }) => ({
    closeNotSigned: mocks.closeNotSigned,
    buildAt: (rate: number) =>
      mocks.isCovered
        ? {
            hex: `${utxos} at ${rate}`,
            psbt: new Uint8Array([rate]),
            fee: rate * 141,
            droppedChange: 7,
          }
        : null,
    sign: mocks.sign.mockImplementation(({ hex }: { hex: string }) =>
      Promise.resolve(mocks.isSigned ? `signed ${hex}` : null)
    ),
  }),
}));

const reviewed: ReviewedSend = {
  tx: 'signed coins at 2',
  unsignedTx: 'coins at 2',
  psbt: '02',
  values: {
    amount: '0.0007',
    recipient: 'recipient',
    fee: '',
    feeCurrency: 'BTC',
    feeType: '',
    memo: '',
    recipientBnsName: '',
    symbol: 'BTC',
  },
  isSendingMax: false,
  fee: 282,
  droppedChange: 0,
  feeRate: 2,
  choice: { option: 'standard' },
  calculatedAt: START,
  change: null,
  time: '~30 min',
  madeFor: { accountId: 'aabbccdd:0', networkId: 'mainnet' },
};
const send = vi.fn(() => Promise.resolve());

async function confirmAt(ms: number, page: Partial<ReviewedSend> = {}) {
  const { result } = renderHook(() => useConfirmReviewedSend({ ...reviewed, ...page }, send, true));
  vi.setSystemTime(START + ms);
  await act(() => result.current.confirm());
}
/** How often the send went out, was shown again, and led to the fee page. */
function outcome() {
  return [send, mocks.toReview, mocks.toFeePage].map(({ mock }) => mock.calls.length);
}
const sent = [1, 0, 0];
const shownAgain = [0, 1, 0];
const onFeePage = [0, 0, 1];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  Object.assign(mocks, {
    coins: { spendable: 'coins', status: 'ready' },
    highRate: 3,
    rates: { rate: 2 },
    wallet: 'software',
    isCovered: true,
    isSigned: true,
    owner: reviewed.madeFor,
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('confirming a reviewed send', () => {
  it('sends it for ten minutes, whatever the fee rates do', async () => {
    mocks.rates = { rate: 20 };
    await confirmAt(10 * MINUTE);
    expect(outcome()).toEqual(sent);
  });

  it('sends it later when the rate and the coins give the same transaction', async () => {
    await confirmAt(60 * MINUTE);
    expect(outcome()).toEqual(sent);
  });

  it('stays as it is when the one in its place was not signed', async () => {
    Object.assign(mocks, { rates: { rate: 20 }, isSigned: false });
    await confirmAt(10 * MINUTE + 1);
    expect(outcome()).toEqual([0, 0, 0]);
  });

  it.each([
    ['after ten minutes', 10 * MINUTE + 1],
    ['when the clock was set back', -MINUTE],
  ])('%s shows it at the present rate in its place', async (_, at) => {
    mocks.rates = { rate: 20 };
    await confirmAt(at);
    expect(outcome()).toEqual(shownAgain);
    expect(mocks.toReview).toHaveBeenCalledWith({
      ...reviewed,
      tx: 'signed coins at 20',
      unsignedTx: 'coins at 20',
      psbt: '14',
      fee: 2_820,
      droppedChange: 7,
      feeRate: 20,
      calculatedAt: START + at,
      change: 'rates',
    });
  });

  it('shows it again when only the coins changed', async () => {
    mocks.coins = { spendable: 'other coins', status: 'ready' };
    await confirmAt(11 * MINUTE);
    expect(outcome()).toEqual(shownAgain);
    expect(mocks.toReview.mock.calls[0][0]).toMatchObject({ change: 'coins', feeRate: 2 });
  });

  it('keeps a typed rate', async () => {
    await confirmAt(11 * MINUTE, { choice: { typed: 2 } });
    expect(outcome()).toEqual(sent);
  });

  it.each<[string, Partial<Wallet>, Partial<ReviewedSend>]>([
    ['without current fee rates', { rates: null }, {}],
    ['for a typed rate above its bound', { highRate: 0.01 }, { choice: { typed: 2 } }],
    ['while the coins are checked', { coins: { spendable: 'coins', status: 'checking' } }, {}],
    ['when the coins do not cover it', { isCovered: false }, {}],
    ['for a hardware device', { rates: { rate: 20 }, wallet: 'ledger' }, {}],
  ])('opens the fee page %s', async (_, state, page) => {
    Object.assign(mocks, state);
    await confirmAt(11 * MINUTE, page);
    expect(outcome()).toEqual(onFeePage);
    expect(mocks.toFeePage).toHaveBeenCalledWith(
      false,
      mocks.coins.spendable,
      reviewed.values,
      true
    );
  });

  it('starts again on the fee page, in place of this one, with the same send', () => {
    const { result } = renderHook(() => useConfirmReviewedSend(reviewed, send, true));
    act(() => result.current.startAgain());
    expect(outcome()).toEqual(onFeePage);
    expect(mocks.toFeePage).toHaveBeenCalledWith(
      false,
      mocks.coins.spendable,
      reviewed.values,
      true
    );
  });

  describe.each<[string, Partial<MadeFor>]>([
    ['another account', { accountId: 'aabbccdd:1' }],
    ['the same place on another key', { accountId: '11223344:0' }],
    ['another network', { networkId: 'testnet4' }],
  ])('once the wallet is on %s', (_label, other) => {
    const owner = { ...reviewed.madeFor, ...other };

    // The fee is too old in the second and the coins are others in the third: neither
    // makes it a send of the account that is set.
    it.each<[string, number, Partial<Wallet>]>([
      ['at once', 0, {}],
      ['after ten minutes', 11 * MINUTE, { rates: { rate: 20 } }],
      ['with other coins', 11 * MINUTE, { coins: { spendable: 'its coins', status: 'ready' } }],
      ['where the fee page would open', 11 * MINUTE, { rates: null }],
    ])('neither sends nor calculates it again, %s', async (_when, ms, state) => {
      Object.assign(mocks, { owner }, state);
      const { result } = renderHook(() => useConfirmReviewedSend(reviewed, send, true));
      vi.setSystemTime(START + ms);
      await act(() => result.current.confirm());
      await act(() => result.current.confirm());
      expect(outcome()).toEqual([0, 0, 0]);
      expect(mocks.sign).not.toHaveBeenCalled();
      expect(result.current.change).toBe(
        'networkId' in other ? 'network-changed' : 'account-changed'
      );
    });

    it('starts a new send with what was typed', () => {
      Object.assign(mocks, { owner });
      const { result } = renderHook(() => useConfirmReviewedSend(reviewed, send, true));
      act(() => result.current.startAgain());
      expect(outcome()).toEqual([0, 0, 0]);
      expect(mocks.toNewSend.mock.calls).toEqual([[false, reviewed.values]]);
    });

    it('sends it when the wallet is back on its own', async () => {
      Object.assign(mocks, { owner });
      const { result, rerender } = renderHook(() => useConfirmReviewedSend(reviewed, send, true));
      mocks.owner = { ...reviewed.madeFor };
      rerender();
      expect(result.current.change).toBeNull();
      await act(() => result.current.confirm());
      expect(outcome()).toEqual(sent);
    });
  });

  it('waits a second on every transaction it shows', () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ tx }) => useConfirmReviewedSend({ ...reviewed, tx }, send, true),
      { initialProps: { tx: 'one' } }
    );
    expect(result.current.isHeld).toBe(true);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(result.current.isHeld).toBe(false);
    rerender({ tx: 'two' });
    expect(result.current.isHeld).toBe(true);
  });

  it('begins that second when all of the page was seen, and again after it was not', () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ isSeen }) => useConfirmReviewedSend(reviewed, send, isSeen),
      { initialProps: { isSeen: false } }
    );
    for (const _ of ['first', 'again']) {
      act(() => void vi.advanceTimersByTime(5_000));
      expect(result.current.isHeld).toBe(true);
      rerender({ isSeen: true });
      act(() => void vi.advanceTimersByTime(999));
      expect(result.current.isHeld).toBe(true);
      act(() => void vi.advanceTimersByTime(1));
      expect(result.current.isHeld).toBe(false);
      rerender({ isSeen: false });
    }
  });
});

it.each([0, 11 * MINUTE])(
  'takes the notice of the last try away at every press (%i ms)',
  async ms => {
    await confirmAt(ms);
    expect(mocks.closeNotSigned).toHaveBeenCalledOnce();
  }
);
