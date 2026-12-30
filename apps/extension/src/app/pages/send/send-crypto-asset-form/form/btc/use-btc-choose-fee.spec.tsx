// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { useBtcChooseFee } from './use-btc-choose-fee';

/** A fee is chosen with fee rates that are current at the click. */
const mocks = vi.hoisted(() => ({
  areRatesCurrent: true,
  isSigned: true,
  toReview: vi.fn(),
  buildAt: vi.fn(),
  closeNotSigned: vi.fn(),
}));
vi.mock('./btc-choose-fee', () => ({
  useBtcChooseFeeState: () => ({
    isSendingMax: false,
    txValues: { recipient: 'recipient', amount: '0.0007' },
    utxos: [],
  }),
}));
vi.mock('./use-btc-send-transaction', () => ({
  useBtcSendTransaction: () => ({
    buildAt: mocks.buildAt,
    notSigned: 'why',
    closeNotSigned: mocks.closeNotSigned,
    sign: ({ hex }: { hex: string }) => Promise.resolve(mocks.isSigned ? `signed ${hex}` : null),
  }),
}));
vi.mock('../../hooks/use-send-form-navigate', () => ({
  useSendFormNavigate: () => ({ toConfirmAndSignBtcTransaction: mocks.toReview }),
}));
vi.mock('@app/query/bitcoin/fees/current-fee-rates', () => ({
  useFeeRatesAtClick: () => ({ readNow: () => (mocks.areRatesCurrent ? {} : null) }),
}));

const chosen = { feeRate: 3, feeValue: 424, time: '~10 min', choice: { option: 'high' } } as const;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.areRatesCurrent = true;
  mocks.isSigned = true;
  mocks.buildAt.mockReturnValue({
    hex: 'aa',
    psbt: new Uint8Array([7]),
    fee: 500,
    droppedChange: 76,
  });
});

it('reviews what the transaction pays, not what the option listed', async () => {
  const { result } = renderHook(() => useBtcChooseFee());
  await result.current.previewTransaction(chosen);
  expect(mocks.buildAt).toHaveBeenCalledWith(3);
  expect(mocks.toReview.mock.calls[0][0]).toMatchObject({
    tx: 'signed aa',
    unsignedTx: 'aa',
    psbt: '07',
    fee: 500,
    droppedChange: 76,
    feeRate: 3,
    choice: { option: 'high' },
    change: null,
  });
});

it('chooses nothing while the fee rates are too old', async () => {
  mocks.areRatesCurrent = false;
  const { result } = renderHook(() => useBtcChooseFee());
  await result.current.previewTransaction(chosen);
  expect(mocks.buildAt).not.toHaveBeenCalled();
  expect(mocks.toReview).not.toHaveBeenCalled();
});

it('stays on the fee page when nothing was signed', async () => {
  mocks.isSigned = false;
  const { result } = renderHook(() => useBtcChooseFee());
  await result.current.previewTransaction(chosen);
  expect(mocks.buildAt).toHaveBeenCalledWith(3);
  expect(mocks.toReview).not.toHaveBeenCalled();
});

it.each([true, false])(
  'takes the notice of the last try away first (current rates: %s)',
  async is => {
    mocks.areRatesCurrent = is;
    const { result } = renderHook(() => useBtcChooseFee());
    expect(result.current.notSigned).toBe('why');
    expect(mocks.closeNotSigned).not.toHaveBeenCalled();
    await result.current.previewTransaction(chosen);
    expect(mocks.closeNotSigned).toHaveBeenCalledOnce();
  }
);
