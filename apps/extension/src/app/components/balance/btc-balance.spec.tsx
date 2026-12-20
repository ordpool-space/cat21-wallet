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
  data?: BtcBalanceAmounts;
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
      data: createBtcBalance(createMoney(12_345, 'BTC')),
    };
    renderBalance();
    expect(screen.getByText('0.00012345 BTC')).toBeTruthy();
  });
});

describe('BtcBalance: an unchecked coin', () => {
  it.todo('"Unknown", "1 coin could not be checked: <cause>" and Try again, no number');
});
