// @vitest-environment jsdom
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { isBefore } from '@tests/unit/document-order';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BitcoinChooseFee } from './bitcoin-choose-fee';

/* HACK -- Cat21: no fee is offered against a balance that could not be read;
   the screen says the balance is unknown instead. The balance query is mocked
   at its boundary with the fields `toFetchState` reads; the fee tabs are
   mocked as the screen's collaborator. */

const query = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});
vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceWithoutQuoteQuery: () => query.current,
}));
const coinQuery = vi.hoisted(() => {
  const stub: { current: object } = { current: {} };
  return stub;
});
vi.mock('@app/query/bitcoin/utxos/utxos.query', () => ({
  useKeepAccountUtxos: () => vi.fn(),
  useGetAccountUtxosQuery: () => coinQuery.current,
}));
vi.mock('@leather.io/services', () => ({
  emptyUtxos: { available: [], confirmed: [], inbound: [], outbound: [] },
  getHttpCacheService: () => ({ clear: () => Promise.resolve() }),
  getUtxosService: () => ({ getAccountUtxos: () => Promise.resolve() }),
}));
vi.mock('@app/services/accounts/use-native-segwit-account-request', () => ({
  useNativeSegwitAccountRequest: () => ({ account: {} }),
}));
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/components/bitcoin-custom-fee/bitcoin-custom-fee', () => ({
  BitcoinCustomFee: () => null,
}));
vi.mock('@app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee', () => ({
  MAX_FEE_RATE_MULTIPLIER: 50,
}));
// The plain send's coins (`usePlainSendCoins`), mocked as the screen's
// collaborator: settled, nothing kept out, one spendable coin of 12 000 sats,
// less than the 12 345-sat balance (which counts coins a send keeps out).
const settledCoins = {
  status: 'ready',
  contentCheck: 'checked',
  spendable: [{ txid: 'aa', vout: 0, value: 12_000 }],
  keptOut: { assets: [], unknown: [], scanning: [] },
  unchecked: [],
  retryScans: () => undefined,
  isRetrying: false,
  refetchCoins: () => Promise.resolve(),
};
const sendCoins = vi.hoisted(() => {
  const stub: { current: object | null } = { current: null };
  return stub;
});
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => sendCoins.current ?? settledCoins,
}));
// "Try again" reads the balances and coins again; the query client is the boundary.
const retryBtcReads = vi.hoisted(() => vi.fn());
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry: retryBtcReads }),
}));
// The kept-out line is the screen's collaborator; a stand-in with its testid
// shows where the screen places it.
vi.mock('@app/features/plain-send-coins/plain-send-coins-notice', async importOriginal => ({
  ...(await importOriginal<object>()),
  PlainSendCoinsNotice: () => <div data-testid="plain-send-kept-out" />,
  PlainSendHeld: () => null,
}));
vi.mock('./components/choose-fee-tabs', () => ({
  ChooseFeeTabs: () => <div data-testid="fee-choice" />,
}));

const failedRead = {
  isLoading: false,
  isError: true,
  isFetching: false,
  error: new Error('utxos: HTTP 503'),
  refetch: () => Promise.resolve(),
};

const knownBalance = {
  isLoading: false,
  isError: false,
  isFetching: false,
  error: null,
  refetch: () => Promise.resolve(),
  data: { btc: createBtcBalance(createMoney(12_345, 'BTC')), unchecked: [] },
};
const knownCoins = {
  isLoading: false,
  isError: false,
  isFetching: false,
  error: null,
  refetch: () => Promise.resolve(),
  data: { available: [], confirmed: [], inbound: [], outbound: [] },
};

afterEach(cleanup);

function renderChooseFee() {
  render(
    <RadixTooltip.Provider>
      <BitcoinChooseFee
        amount={createMoney(10_000, 'BTC')}
        defaultToCustomFee={false}
        feesList={<div />}
        isLoading={false}
        isSendingMax={false}
        onChooseFee={() => Promise.resolve()}
        onSetSelectedFeeType={() => undefined}
        onValidateBitcoinSpend={() => false}
        recipients={[]}
        recommendedFeeRate="1"
        showError={false}
      />
    </RadixTooltip.Provider>
  );
}

describe('BitcoinChooseFee', () => {
  it('says the balance is unknown and offers no fee', () => {
    query.current = failedRead;
    coinQuery.current = knownCoins;
    renderChooseFee();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
    expect(screen.queryByTestId('fee-choice')).toBeNull();
  });

  it('offers the fees and shows the available balance once balance and coins are known', () => {
    query.current = knownBalance;
    coinQuery.current = knownCoins;
    renderChooseFee();
    expect(screen.getByTestId('fee-choice')).toBeTruthy();
    // HACK -- Cat21: the kept-out line is read before the fee choice.
    expect(
      isBefore(screen.getByTestId('plain-send-kept-out'), screen.getByTestId('fee-choice'))
    ).toBe(true);
    // HACK -- Cat21: what the send can pay from, the spendable coins, not the balance.
    expect(screen.getByText('0.00012 BTC')).toBeTruthy();
    expect(screen.queryByText('0.00012345 BTC')).toBeNull();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeNull();
  });

  it('offers no fee while the coins are unread, even with a known balance', () => {
    query.current = knownBalance;
    coinQuery.current = failedRead;
    renderChooseFee();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
    expect(screen.queryByTestId('fee-choice')).toBeNull();
  });
});

describe('BitcoinChooseFee: Available balance while a coin is unchecked', () => {
  it('reads "Unknown" with the reason and Try again, no number', () => {
    query.current = knownBalance;
    coinQuery.current = knownCoins;
    const held = {
      txid: 'cc',
      vout: 0,
      value: 1_234_567,
      address: 'bc1q',
      path: '',
      keyOrigin: '',
    };
    sendCoins.current = {
      ...settledCoins,
      unchecked: [{ coin: held, cause: 'cat21-ord answered HTTP 503' }],
    };
    renderChooseFee();
    sendCoins.current = null;
    expect(screen.getByTestId('plain-send-available-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(screen.getByText('Unknown')).toBeTruthy();
    // The spendable coins' total (12 000 sats) is not shown in its place.
    expect(screen.queryByText('0.00012 BTC')).toBeNull();
    fireEvent.click(screen.getByTestId('plain-send-available-unchecked-retry'));
    expect(retryBtcReads).toHaveBeenCalledTimes(1);
  });
});
