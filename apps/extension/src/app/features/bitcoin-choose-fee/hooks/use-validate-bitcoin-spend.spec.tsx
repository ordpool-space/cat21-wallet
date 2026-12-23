// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { BtcBalance } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { useValidateBitcoinSpend } from './use-validate-bitcoin-spend';

/* HACK -- Cat21: while the balance is unknown no spend passes, and the screen
   does not claim the balance is too low: it does not know the balance. The
   balance query is mocked at its boundary with the fields `toFetchState`
   reads. */

interface BalanceQueryStub {
  data?: BtcBalance;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch(): Promise<unknown>;
}

const query = vi.hoisted(() => {
  const stub: { current: BalanceQueryStub } = {
    current: { isLoading: false, isError: false, error: null, refetch: () => Promise.resolve() },
  };
  return stub;
});

/* HACK -- Cat21: "Try again" makes the next address scan a full one; the scan
   service is the module's IO boundary. */
const forgetAddressScanFrontiers = vi.hoisted(() => vi.fn());
// The services package also loads the signing libraries, which jsdom cannot run;
// nothing here calls them.
vi.mock('@leather.io/bitcoin', () => ({}));
vi.mock('@app/query/bitcoin/address-scan', () => ({ forgetAddressScanFrontiers }));
vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceWithoutQuoteQuery: () => query.current,
}));
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));

// The plain send's coins, mocked as the hook's collaborator: settled, one coin
// worth the balance the test sets, so the spendable total is that balance.
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({
    status: 'ready',
    contentCheck: 'checked',
    spendable:
      query.current.data == null
        ? []
        : [{ txid: 'aa', vout: 0, value: query.current.data.availableBalance.amount.toNumber() }],
    keptOut: { assets: [], unknown: [], scanning: [] },
  }),
}));

// Amounts in sats, as `createMoney` takes a number.
const amount = createMoney(10_000, 'BTC');

describe('useValidateBitcoinSpend', () => {
  it('passes no spend while the balance is unknown and claims no shortfall', () => {
    query.current = { ...query.current, isError: true, error: new Error('utxos: HTTP 503') };
    const { result } = renderHook(() => useValidateBitcoinSpend(amount, false));

    let amountOk = true;
    let feeOk = true;
    act(() => {
      amountOk = result.current.onValidateBitcoinAmountSpend(100);
      feeOk = result.current.onValidateBitcoinFeeSpend(100);
    });

    expect([amountOk, feeOk]).toEqual([false, false]);
    expect(result.current.showInsufficientBalanceError).toBe(false);
  });

  it('passes a spend the known balance covers', () => {
    query.current = {
      ...query.current,
      isError: false,
      error: null,
      data: createBtcBalance(createMoney(100_000, 'BTC')),
    };
    const { result } = renderHook(() => useValidateBitcoinSpend(amount, false));
    expect(result.current.onValidateBitcoinAmountSpend(100)).toBe(true);
  });

  it('flags a spend above the known balance as a shortfall', () => {
    query.current = {
      ...query.current,
      data: createBtcBalance(createMoney(10_500, 'BTC')),
    };
    const { result } = renderHook(() => useValidateBitcoinSpend(amount, false));
    let ok = true;
    act(() => {
      ok = result.current.onValidateBitcoinAmountSpend(1_000);
    });
    expect(ok).toBe(false);
    expect(result.current.showInsufficientBalanceError).toBe(true);
  });
});
