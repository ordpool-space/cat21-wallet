// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { useBtcSendTransaction } from './use-btc-send-transaction';

/** The builder, the signer and the log are mocked. */
const mocks = vi.hoisted(() => ({ sign: vi.fn(), error: vi.fn() }));
vi.mock('@app/common/hooks/balance/use-calculate-max-spend', () => ({
  useCalculateMaxBitcoinSpend: () => vi.fn(),
}));
vi.mock('@app/common/transactions/bitcoin/use-generate-bitcoin-tx', () => ({
  useGenerateUnsignedBitcoinTx: () => () => ({ psbt: new Uint8Array([1]), signingConfig: [] }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => ({
  useSignBitcoinTx: () => mocks.sign,
}));
vi.mock('@shared/logger', () => ({ logger: { error: mocks.error } }));

function openPage() {
  const { result } = renderHook(() =>
    useBtcSendTransaction({
      recipient: 'recipient',
      amount: createMoney(70_000, 'BTC'),
      isSendingMax: false,
      utxos: [],
    })
  );
  async function sign() {
    const built = result.current.buildAt(2);
    if (!built) throw new Error('nothing built');
    return await act(() => result.current.sign(built));
  }
  return { result, sign };
}

beforeEach(() => vi.clearAllMocks());

it('hands out the finished transaction', async () => {
  const finalize = vi.fn();
  mocks.sign.mockResolvedValue({ finalize, hex: 'aa' });
  const { result, sign } = openPage();
  expect(await sign()).toBe('aa');
  expect(finalize).toHaveBeenCalledOnce();
  expect(result.current.notSigned).toBeNull();
  expect(mocks.error).not.toHaveBeenCalled();
});

it('keeps why nothing was signed until it is closed, and logs only the kind', async () => {
  mocks.sign.mockRejectedValue(new TypeError('no key for bc1qw508d6 with 70000 sats'));
  const { result, sign } = openPage();
  expect(await sign()).toBeNull();
  expect(result.current.notSigned).toBe(
    'The transaction could not be signed, so this try sent nothing.'
  );
  expect(mocks.error.mock.calls).toEqual([['The send was not signed', { kind: 'TypeError' }]]);
  act(() => result.current.closeNotSigned());
  expect(result.current.notSigned).toBeNull();
});
