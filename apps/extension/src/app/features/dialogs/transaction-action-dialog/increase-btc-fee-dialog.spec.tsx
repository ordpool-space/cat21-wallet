// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

import { IncreaseBtcFeeSheet } from './increase-btc-fee-dialog';

/* HACK -- Cat21: the fee bump dialog says "Balance unknown" for an unread
   balance, never 0, and offers no replacement while its coins are unread
   (they name the keys that sign the replacement). The balance and coin
   queries are mocked at their boundary with the fields `toFetchState` reads;
   the fee hook and the actions are mocked as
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
  useLocationStateWithCache: () => routeTxid.current,
}));
const TXID = 'aa'.repeat(32);
/** What the route names as the transaction. */
const routeTxid: { current: unknown } = { current: TXID };
const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const OWN_ADDRESS = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const originalState = {
  current: {
    locktime: 0,
    outputs: [
      { address: RECIPIENT, valueSats: 30_000 },
      { address: RECIPIENT, valueSats: 1_234 },
      { address: OWN_ADDRESS, valueSats: 49_000 },
    ],
  },
};
const isReadFromServerState = { current: false };
const asked = vi.fn();
/** The unconfirmed descendants the hook read; `known` with none unless a test sets it. */
const descendantsState: { current: unknown } = {
  current: { status: 'known', descendants: [], feeSats: 0 },
};
/** Whether the fee may be raised; allowed unless a test sets it. */
const bumpCheckState: { current: unknown } = { current: { status: 'allowed', inputs: [] } };
const heldBackState: { current: string | null } = { current: null };
const submitted = vi.fn();
vi.mock('./hooks/use-btc-increase-fee', () => ({
  useBtcIncreaseFee: (txid: string) => ({
    asked: asked(txid),
    isBroadcasting: false,
    onSubmit: (...args: unknown[]) => submitted(...args),
    validationSchema: undefined,
    recipients: [],
    minimumFeeRate: 2,
    original: originalState.current,
    originalFeeSats: 200,
    isReadFromServer: isReadFromServerState.current,
    descendants: descendantsState.current,
    bumpCheck: bumpCheckState.current,
    quoteFee: (rate: string) =>
      /^[0-9]+$/u.test(rate)
        ? { feeSats: Number(rate) * 600, error: null }
        : { feeSats: null, error: 'the reason' },
    heldBack: heldBackState.current,
  }),
}));
// "Try again" reads the balances and coins again; the query client is the boundary.
const retryBtcReads = vi.hoisted(() => vi.fn());
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry: retryBtcReads }),
}));
vi.mock('./components/transaction-actions', () => ({
  TransactionActions: ({ isDisabled, onSubmit }: { isDisabled: boolean; onSubmit(): void }) => (
    <button data-testid="bump-submit" disabled={isDisabled} onClick={onSubmit} />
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
  heldBackState.current = null;
  routeTxid.current = TXID;
  isReadFromServerState.current = false;
  originalState.current = { ...originalState.current, locktime: 0 };
  asked.mockReset();
  submitted.mockReset();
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
    expect(screen.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeTruthy();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(false);
  });

  it('offers no replacement while its signing coins are unread', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = failedRead;
    renderSheet();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
    expect(screen.queryByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeNull();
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
    expect(screen.queryByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeNull();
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
    expect(screen.queryByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeNull();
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
    expect(screen.queryByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeNull();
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
    expect(screen.queryByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeNull();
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
    expect(screen.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeTruthy();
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
    expect(screen.queryByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeNull();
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
    expect(screen.queryByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeNull();
  });
});

describe('IncreaseBtcFeeSheet: the fee of the replacement', () => {
  function renderKnown() {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    renderSheet();
  }
  function rateField() {
    return screen.getByTestId<HTMLInputElement>(ActivitySelectors.TransactionActionFeeInput);
  }

  it('shows the fee for the rate in the field beside the one paid now', () => {
    renderKnown();
    const line = screen.getByTestId('increase-fee-new-fee');
    expect(line.textContent).toBe('New fee: 1\u00a0200\u00a0sats (before: 200\u00a0sats)');
    fireEvent.change(rateField(), { target: { value: '3' } });
    expect(line.textContent).toBe('New fee: 1\u00a0800\u00a0sats (before: 200\u00a0sats)');
  });

  it('shows no fee for a rate that is not taken, only the reason', () => {
    renderKnown();
    fireEvent.change(rateField(), { target: { value: '3x' } });
    expect(screen.queryByTestId('increase-fee-new-fee')).toBeNull();
    expect(screen.getByTestId('increase-fee-error').textContent).toBe('the reason');
  });

  it('the field is off from Submit until the answer, and Submit hands over what it holds', async () => {
    const answer = Promise.withResolvers<void>();
    submitted.mockReturnValue(answer.promise);
    renderKnown();
    fireEvent.change(rateField(), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('bump-submit'));
    await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
    const [values, readFeeRate] = submitted.mock.calls[0];
    expect([values, readFeeRate()]).toEqual([{ feeRate: '4' }, '4']);
    expect(rateField().disabled).toBe(true);
    answer.resolve();
    await waitFor(() => expect(rateField().disabled).toBe(false));
  });

  it.each([
    ['fee-changed', 'The fee changed while your coins were checked. Check it and try again.'],
    [
      'evicts-more',
      'Another transaction spends this one now, and raising the fee would replace it too. Check the list and try again.',
    ],
  ])('says what changed during the check, beside the fee there is now: %s', (heldBack, text) => {
    heldBackState.current = heldBack;
    renderKnown();
    expect(screen.getByTestId('increase-fee-changed').textContent).toBe(text);
    expect(screen.getByTestId('increase-fee-new-fee')).toBeTruthy();
    expect(screen.getByTestId('bump-submit').hasAttribute('disabled')).toBe(false);
  });
});

describe('IncreaseBtcFeeSheet: who gets what in the replacement', () => {
  function renderKnown() {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    coinQuery.signing = knownCoins;
    renderSheet();
  }
  /** The text without the spaces an address and an amount are set with. */
  function shownOutputs() {
    return screen
      .queryAllByTestId('increase-fee-output')
      .map(({ textContent }) => (textContent ?? '').replace(/\s/gu, ''));
  }

  it('names every recipient with the whole address and the amount, in order', () => {
    renderKnown();
    expect(shownOutputs()).toEqual([
      `To30000sats${RECIPIENT}`,
      `To1234sats${RECIPIENT}`,
      `Backtoyou48000sats${OWN_ADDRESS}`,
    ]);
    expect(screen.getByText('Transaction aaaaaaaa…aaaaaaaa')).toBeTruthy();
    expect(asked).toHaveBeenCalledWith(TXID);
  });

  it('the change follows the fee of the typed rate, and has no amount without one', () => {
    renderKnown();
    const field = screen.getByTestId(ActivitySelectors.TransactionActionFeeInput);
    fireEvent.change(field, { target: { value: '3' } });
    expect(shownOutputs()[2]).toBe(`Backtoyou47400sats${OWN_ADDRESS}`);
    fireEvent.change(field, { target: { value: '3x' } });
    expect(shownOutputs()[2]).toBe(`Backtoyou${OWN_ADDRESS}`);
  });

  it('says that the first output of a mint mints a cat', () => {
    renderKnown();
    expect(screen.queryByText('Mints a cat')).toBeNull();
    cleanup();
    originalState.current = { ...originalState.current, locktime: 21 };
    renderKnown();
    expect(shownOutputs()).toEqual([
      `To30000sats${RECIPIENT}Mintsacat`,
      `To1234sats${RECIPIENT}`,
      `Backtoyou48000sats${OWN_ADDRESS}`,
    ]);
  });

  it('says that the transaction was read from the server, and only then', () => {
    renderKnown();
    expect(screen.queryByTestId('increase-fee-read-from-server')).toBeNull();
    cleanup();
    isReadFromServerState.current = true;
    renderKnown();
    expect(screen.getByTestId('increase-fee-read-from-server').textContent).toBe(
      'This wallet has no copy of its own of this transaction, so it was read from the server. It was signed with your key, but it may be an old transaction that was never sent. Raise the fee only if you know these recipients and amounts.'
    );
  });

  it('the sentence about the server stands before the recipients', () => {
    isReadFromServerState.current = true;
    renderKnown();
    const [firstOutput] = screen.getAllByTestId('increase-fee-output');
    const sentence = screen.getByTestId('increase-fee-read-from-server');
    expect(sentence.compareDocumentPosition(firstOutput)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it.each<[string, string, string | null, string[]]>([
    ['the new fee', '3', null, ['increase-fee-new-fee']],
    ['why there is none', '3x', null, ['increase-fee-error']],
    [
      'why nothing was signed',
      '3',
      'evicts-more',
      ['increase-fee-changed', 'increase-fee-new-fee'],
    ],
  ])('what Submit does stands outside the part that scrolls: %s', (_what, rate, heldBack, ids) => {
    heldBackState.current = heldBack;
    renderKnown();
    const field = screen.getByTestId(ActivitySelectors.TransactionActionFeeInput);
    fireEvent.change(field, { target: { value: rate } });
    const scrolling = screen.getByTestId('increase-fee-content');
    expect(scrolling.contains(field)).toBe(true);
    for (const id of ids) expect(scrolling.contains(screen.getByTestId(id))).toBe(false);
  });

  it('names none while the fee may not be raised', () => {
    bumpCheckState.current = { status: 'checking' };
    isReadFromServerState.current = true;
    renderKnown();
    expect(shownOutputs()).toEqual([]);
    expect(screen.queryByTestId('increase-fee-read-from-server')).toBeNull();
  });

  it.each([undefined, 'aa', { txid: TXID }])('shows nothing for no txid: %j', state => {
    routeTxid.current = state;
    renderKnown();
    expect(screen.queryByTestId('bump-submit')).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });
});
