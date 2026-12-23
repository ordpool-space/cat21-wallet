// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

import { IncreaseBtcFeeSheet } from './increase-btc-fee-dialog';

/* HACK -- Cat21: the fee bump dialog says "Balance unknown" for an unread
   balance, never 0, and offers no replacement while its coins are unread
   (they name the keys that sign the replacement). The balance and coin
   queries are mocked at their boundary with the fields `toFetchState` reads;
   the transaction, the fee hook, the fee input and the actions are mocked as
   the dialog's collaborators. */

const balanceQuery = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});
const coinQuery = vi.hoisted(() => {
  const stub: { current: object; signing: object } = { current: {}, signing: {} };
  return stub;
});

vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceWithoutQuoteQuery: () => balanceQuery.current,
}));
// The native segwit request (the replacement's signing coins) excludes taproot.
vi.mock('@app/query/bitcoin/utxos/utxos.query', () => ({
  useGetAccountUtxosQuery: (request: { exclusions?: object }) =>
    request.exclusions ? coinQuery.signing : coinQuery.current,
}));
// The BTC price is the balance's collaborator; nothing here shows dollars.
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => null,
}));
vi.mock('@leather.io/services', () => ({
  emptyUtxos: { available: [], confirmed: [], inbound: [], outbound: [] },
  getHttpCacheService: () => ({ clear: () => Promise.resolve() }),
  getUtxosService: () => ({ getAccountUtxos: () => Promise.resolve() }),
}));
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));
vi.mock('@app/services/accounts/use-native-segwit-account-request', () => ({
  useNativeSegwitAccountRequest: () => ({ account: {}, exclusions: { taprootAddresses: true } }),
}));
vi.mock('@app/common/hooks/use-location-state', () => ({
  useLocationStateWithCache: () => ({ txid: 'aa', fee: 200, vin: [], vout: [] }),
}));
/** The unconfirmed descendants the hook read; `known` with none unless a test sets it. */
const descendantsState: { current: unknown } = {
  current: { status: 'known', descendants: [], feeSats: 0 },
};
/** Whether the fee may be raised; allowed unless a test sets it. */
const bumpCheckState: { current: unknown } = { current: { status: 'allowed', inputs: [] } };
vi.mock('./hooks/use-btc-increase-fee', () => ({
  useBtcIncreaseFee: () => ({
    isBroadcasting: false,
    onSubmit: () => Promise.resolve(),
    validationSchema: undefined,
    recipients: [],
    minimumFeeRate: 2,
    descendants: descendantsState.current,
    bumpCheck: bumpCheckState.current,
  }),
}));
vi.mock('@app/components/bitcoin-transaction-item/bitcoin-transaction-item', () => ({
  BitcoinTransactionItem: () => null,
}));
vi.mock('@app/components/bitcoin-custom-fee/bitcoin-custom-fee-input', () => ({
  BitcoinCustomFeeInput: () => <div data-testid="fee-input" />,
}));
// "Try again" reads the balances and coins again; the query client is the boundary.
const retryBtcReads = vi.hoisted(() => vi.fn());
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry: retryBtcReads }),
}));
vi.mock('./components/transaction-actions', () => ({
  TransactionActions: ({ isDisabled }: { isDisabled: boolean }) => (
    <button data-testid="bump-submit" disabled={isDisabled} />
  ),
}));

const failedRead = {
  isLoading: false,
  isError: true,
  isFetching: false,
  error: new Error('utxos: HTTP 503'),
  refetch: () => Promise.resolve(),
};
const knownBalance = {
  ...failedRead,
  isError: false,
  error: null,
  data: { btc: createBtcBalance(createMoney(12_345, 'BTC')), unchecked: [] },
};
const knownCoins = {
  ...failedRead,
  isError: false,
  error: null,
  data: { available: [], confirmed: [], inbound: [], outbound: [] },
};

afterEach(() => {
  cleanup();
  descendantsState.current = { status: 'known', descendants: [], feeSats: 0 };
  bumpCheckState.current = { status: 'allowed', inputs: [] };
});

function renderSheet() {
  render(
    <RadixTooltip.Provider>
      <MemoryRouter initialEntries={[RouteUrls.IncreaseBtcFee]}>
        <IncreaseBtcFeeSheet />
      </MemoryRouter>
    </RadixTooltip.Provider>
  );
}

describe('IncreaseBtcFeeSheet', () => {
  it('says "Balance unknown" for an unread balance, and shows no amount', () => {
    balanceQuery.current = failedRead;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    renderSheet();
    expect(screen.getByText('Balance unknown')).toBeTruthy();
    expect(screen.queryByText(/BTC/u)).toBeNull();
  });

  it('shows the balance it read', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    renderSheet();
    expect(screen.getByText('Balance: 0.00012345 BTC')).toBeTruthy();
    expect(screen.getByTestId('fee-input')).toBeTruthy();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(false);
  });

  it('offers no replacement while its signing coins are unread', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = failedRead;
    renderSheet();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
    expect(screen.queryByTestId('fee-input')).toBeNull();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(true);
  });

  // The fee preview and the taproot check before the broadcast read the whole
  // account's coins, a query of its own.
  it("offers no replacement while the whole account's coins are unread", () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = failedRead;
    coinQuery.signing = knownCoins;
    renderSheet();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown).textContent).toContain(
      'Coins unknown'
    );
    expect(screen.queryByTestId('fee-input')).toBeNull();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(true);
  });

  // The replacement must pay its unconfirmed descendants' fees (BIP125 rules 3
  // and 4): until they are read, or when they cannot be, nothing is offered.
  it('offers no replacement while the transactions spending it are read', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    descendantsState.current = { status: 'loading' };
    renderSheet();
    expect(screen.getByTestId('increase-fee-descendants-blocked').textContent).toBe(
      'Checking for transactions that spend this one…'
    );
    expect(screen.queryByTestId('fee-input')).toBeNull();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(true);
  });

  it('offers no replacement, and says why, when the transactions spending it cannot be read', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    descendantsState.current = { status: 'blocked', reason: 'read-failed', detail: 'HTTP 503' };
    renderSheet();
    expect(screen.getByTestId('increase-fee-descendants-blocked').textContent).toBe(
      'The transactions that spend this one could not be checked, so its fee cannot be raised safely now. Close this and try again in a moment.'
    );
    expect(screen.queryByTestId('fee-input')).toBeNull();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(true);
  });

  // A pending inscription reveal hangs on this transaction: replacing its
  // commit would invalidate the reveal and lock the funds in the commit output.
  it('offers no replacement, and says why, when a reveal waits on the transaction', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    const reveal = 'bb'.repeat(32);
    descendantsState.current = { status: 'blocked', reason: 'reveal', detail: reveal };
    renderSheet();
    expect(screen.getByTestId('increase-fee-descendants-blocked').textContent).toBe(
      `A transaction that spends this one (${reveal.slice(0, 8)}…${reveal.slice(-8)}) is, or may be, a pending inscription reveal. Raising this fee would replace it and invalidate the signed reveal, which can leave the funds locked in the inscription's commit output. Wait until it confirms.`
    );
    expect(screen.queryByTestId('fee-input')).toBeNull();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(true);
  });

  it('names the transactions the replacement drops before Submit', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    descendantsState.current = {
      status: 'known',
      descendants: [{ txid: 'bb'.repeat(32), feeSats: 1_000 }],
      feeSats: 1_000,
    };
    renderSheet();
    expect(screen.getByTestId('increase-fee-descendants-dropped').textContent).toContain(
      'also replaces the transaction that spends this one (bbbbbbbb…bbbbbbbb)'
    );
    expect(screen.getByTestId('fee-input')).toBeTruthy();
  });

  it('adds no notice when nothing spends the transaction', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    renderSheet();
    expect(screen.queryByTestId('increase-fee-descendants-dropped')).toBeNull();
  });
});

describe('IncreaseBtcFeeSheet: an unchecked coin', () => {
  it('the balance line reads "Unknown" with the reason, no number', () => {
    balanceQuery.current = {
      ...knownBalance,
      data: {
        ...knownBalance.data,
        unchecked: [{ utxo: {}, cause: 'cat21-ord answered HTTP 503' }],
      },
    };
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    renderSheet();
    expect(screen.getByTestId('increase-fee-balance-unchecked-unknown').textContent).toBe(
      'Balance: Unknown'
    );
    expect(screen.getByTestId('increase-fee-balance-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(screen.queryByText(/Balance: \d/u)).toBeNull();
    fireEvent.click(screen.getByTestId('increase-fee-balance-unchecked-retry'));
    expect(retryBtcReads).toHaveBeenCalledTimes(1);
  });
});

describe('IncreaseBtcFeeSheet: the inputs decide whether a fee may be raised', () => {
  it.each([
    ['while they are checked', { status: 'checking' }, 'Checking the coins of this transaction…'],
    [
      'and says why, when it is refused',
      { status: 'refused', reason: 'input-carries-assets', message: 'the reason' },
      'the reason',
    ],
  ])('offers no fee field %s', (_label, state, text) => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    bumpCheckState.current = state;
    renderSheet();
    expect(screen.getByTestId('increase-fee-inputs-blocked').textContent).toBe(text);
    expect(screen.queryByTestId('fee-input')).toBeNull();
    expect(screen.queryByRole('button', { name: /try again/iu })).toBeNull();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(true);
  });

  it.each([
    [
      'the reason of the inputs over a failed read of what spends it',
      { status: 'refused', reason: 'input-carries-assets', message: 'the reason' },
      { status: 'blocked', reason: 'read-failed', detail: 'HTTP 503' },
      'increase-fee-inputs-blocked',
      'increase-fee-descendants-blocked',
    ],
    [
      'a pending reveal over the reason of the inputs',
      { status: 'refused', reason: 'input-carries-assets', message: 'the reason' },
      { status: 'blocked', reason: 'reveal', detail: 'e'.repeat(64) },
      'increase-fee-descendants-blocked',
      'increase-fee-inputs-blocked',
    ],
    [
      'a failed read of what spends it while the inputs are checked',
      { status: 'checking' },
      { status: 'blocked', reason: 'read-failed', detail: 'HTTP 503' },
      'increase-fee-descendants-blocked',
      'increase-fee-inputs-blocked',
    ],
  ])('shows one reason: %s', (_label, check, spenders, shown, hidden) => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    bumpCheckState.current = check;
    descendantsState.current = spenders;
    renderSheet();
    expect(screen.getAllByTestId(shown)).toHaveLength(1);
    expect(screen.queryByTestId(hidden)).toBeNull();
    expect(screen.queryByTestId('fee-input')).toBeNull();
  });
});
