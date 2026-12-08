// @vitest-environment jsdom
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BtcBalance as BtcBalanceAmounts } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BtcBalance } from './btc-balance';

/* HACK -- Cat21: the balance caption says the balance is unknown when the read
   failed, instead of showing 0 BTC. The balance query is mocked at its
   boundary with the fields `toFetchState` reads. */

interface BalanceQueryStub {
  data?: { account: object; btc: BtcBalanceAmounts; quote: BtcBalanceAmounts };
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

vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceQuery: () => query.current,
}));
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/store/settings/settings.actions', () => ({ useTogglePrivateMode: () => vi.fn() }));

afterEach(cleanup);

function renderBalance() {
  render(
    <RadixTooltip.Provider>
      <BtcBalance />
    </RadixTooltip.Provider>
  );
}

describe('BtcBalance', () => {
  it('says the balance is unknown when the read failed, and shows no amount', () => {
    query.current = { ...query.current, isError: true, error: new Error('utxos: HTTP 503') };
    renderBalance();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownCaption).textContent).toBe(
      'Balance unknown'
    );
    expect(screen.queryByText(/BTC/u)).toBeNull();
  });

  it('shows the available balance it read', () => {
    query.current = {
      ...query.current,
      isError: false,
      error: null,
      data: {
        account: {},
        btc: createBtcBalance(createMoney(12_345, 'BTC')),
        quote: createBtcBalance(createMoney(1, 'USD')),
      },
    };
    renderBalance();
    expect(screen.getByText('0.00012345 BTC')).toBeTruthy();
  });
});
