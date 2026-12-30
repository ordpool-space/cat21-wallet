// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { isBefore } from '@tests/unit/document-order';
import { token } from 'leather-styles/tokens';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import type { TransferRecipient } from '@shared/models/form.model';

import { coin, paymentAddress } from '@app/features/plain-send-coins/plain-send-coins.fixtures';

import { BitcoinChooseFee } from './bitcoin-choose-fee';

/* HACK -- Cat21: no fee is offered against a balance that could not be read;
   the screen says the balance is unknown instead. The balance query is mocked
   at its boundary with the fields `toFetchState` reads; the fee tabs are
   mocked as the screen's collaborator. */

const query = vi.hoisted(() => {
  const stub: { current: { error?: Error | null } } = { current: {} };
  return stub;
});
vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceWithoutQuoteQuery: () => ({
    query: query.current,
    lastFailure: query.current.error,
  }),
}));
const coinQuery = vi.hoisted(() => {
  const stub: { current: { error?: Error | null } } = { current: {} };
  return stub;
});
vi.mock('@app/query/bitcoin/utxos/utxos.query', () => ({
  useGetAccountUtxosQuery: () => ({
    query: coinQuery.current,
    lastFailure: coinQuery.current.error,
  }),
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
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => null,
}));
vi.mock('@app/features/psbt-signer/hooks/use-signing-network', () => ({
  useSigningNetwork: () => ({ mode: 'mainnet' }),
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
  isReadAgain: false,
  refetchCoins: () => Promise.resolve(),
  readAgain: () => Promise.resolve(),
  coinsUnknown: null,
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
// A click on this stand-in opens the custom tab.
vi.mock('./components/choose-fee-tabs', () => {
  interface TabsProps {
    isCustomTab: boolean;
    onTabChange(tab: string): void;
  }
  function ChooseFeeTabs({ isCustomTab, onTabChange }: TabsProps) {
    return (
      <button data-testid="fee-choice" onClick={() => onTabChange('custom')}>
        {isCustomTab ? 'custom' : 'recommended'}
      </button>
    );
  }
  return { ChooseFeeTabs, CustomFeeTabs: { Recommended: 'recommended', Custom: 'custom' } };
});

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

function chooseFee({ isLoading = false, defaultToCustomFee = false } = {}) {
  return (
    <RadixTooltip.Provider>
      <BitcoinChooseFee
        amount={createMoney(10_000, 'BTC')}
        amountAtRate={() => createMoney(10_000, 'BTC')}
        selectedFeeRate={null}
        highFeeRate={3}
        defaultToCustomFee={defaultToCustomFee}
        feesList={<div />}
        isLoading={isLoading}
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

function renderChooseFee() {
  return render(chooseFee());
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
    expect(screen.getByText('12 000 sats')).toBeTruthy();
    expect(screen.queryByText('12 345 sats')).toBeNull();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeNull();
  });

  // HACK -- Cat21: the fees end above the footer, also when it says why a coin is not checked.
  it.each([
    ['has its usual height', false],
    ['says why a coin could not be checked', true],
  ])('keeps the fees clear of a footer that %s', (_label, isUnchecked) => {
    query.current = knownBalance;
    coinQuery.current = knownCoins;
    const kept = coin('9', paymentAddress, 9_000);
    const cause = 'cat21-ord answered HTTP 503';
    sendCoins.current = {
      ...settledCoins,
      keptOut: {
        ...settledCoins.keptOut,
        unknown: isUnchecked ? [{ coin: kept, reason: cause, pick: { bucket: 'failed' } }] : [],
      },
      unchecked: isUnchecked ? [{ coin: kept, cause }] : [],
    };
    onTestFinished(() => {
      sendCoins.current = null;
    });
    const [fees, footer] = renderChooseFee().container.firstElementChild?.children ?? [];
    expect(fees.contains(screen.getByTestId('fee-choice'))).toBe(true);
    const reason = screen.queryByTestId('plain-send-available-unchecked-reason');
    expect(footer.contains(reason)).toBe(isUnchecked);
    expect(footer.className).toContain(isUnchecked ? 'pos_relative' : 'pos_absolute');
    expect(fees.getAttribute('style')).toBe(
      isUnchecked ? 'margin-bottom: 0px;' : `margin-bottom: ${token('sizes.footerHeight')};`
    );
  });

  it('offers no fee while the coins are unread, even with a known balance', () => {
    query.current = knownBalance;
    coinQuery.current = failedRead;
    renderChooseFee();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
    expect(screen.queryByTestId('fee-choice')).toBeNull();
  });
});

describe('BitcoinChooseFee: the open tab', () => {
  it('stays open while the fees load again', () => {
    query.current = knownBalance;
    coinQuery.current = knownCoins;
    const { rerender } = renderChooseFee();
    expect(screen.getByTestId('fee-choice').textContent).toBe('recommended');
    fireEvent.click(screen.getByTestId('fee-choice'));
    expect(screen.getByTestId('fee-choice').textContent).toBe('custom');
    rerender(chooseFee({ isLoading: true }));
    expect(screen.queryByTestId('fee-choice')).toBeNull();
    rerender(chooseFee());
    expect(screen.getByTestId('fee-choice').textContent).toBe('custom');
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
    expect(screen.queryByText('12 000 sats')).toBeNull();
    fireEvent.click(screen.getByTestId('plain-send-available-unchecked-retry'));
    expect(retryBtcReads).toHaveBeenCalledTimes(1);
  });
});

/* HACK -- Cat21: the amount of a "send max" is the one the transaction sends at
   the chosen rate; `amountAtRate` stands in for that calculation. */
describe('BitcoinChooseFee: the amount of a "send max"', () => {
  const standardLine = 'Amount at the standard fee rate. The fee you choose changes it.';
  const chosenLine = 'Amount at the chosen fee rate.';
  const missingFunds = 'Fee is too expensive for available bitcoin balance';

  function sentAt(feeRate: number | null) {
    return createMoney(Math.max(0, 10_000 - (feeRate ?? 2) * 100), 'BTC');
  }

  interface Choice {
    isSendingMax?: boolean;
    selectedFeeRate?: number | null;
    typedRate?: string;
    highRate?: number | null;
    recipients?: TransferRecipient[];
  }
  function renderSend({ isSendingMax = true, selectedFeeRate = null, ...typed }: Choice) {
    query.current = knownBalance;
    coinQuery.current = knownCoins;
    render(
      <RadixTooltip.Provider>
        <BitcoinChooseFee
          amount={createMoney(9_999, 'BTC')}
          amountAtRate={sentAt}
          selectedFeeRate={selectedFeeRate}
          defaultToCustomFee={typed.typedRate !== undefined}
          feesList={<div />}
          isLoading={false}
          isSendingMax={isSendingMax}
          onChooseFee={() => Promise.resolve()}
          onSetSelectedFeeType={() => undefined}
          onValidateBitcoinSpend={() => false}
          recipients={typed.recipients ?? []}
          recommendedFeeRate={typed.typedRate ?? '2'}
          highFeeRate={typed.highRate === undefined ? 3 : typed.highRate}
          showError={false}
        />
      </RadixTooltip.Provider>
    );
  }
  function shownAmount() {
    // Money is written with a non-breaking space.
    const heading = screen.queryByRole('heading', { level: 3 });
    return heading?.textContent?.replace(/\s/g, ' ') ?? null;
  }

  it('is the one at the standard rate, and says so, while no rate is chosen', () => {
    renderSend({});
    expect(shownAmount()).toBe('9 800 sats');
    expect(screen.getByText(standardLine)).toBeTruthy();
  });

  it('is the one at the highlighted option', () => {
    renderSend({ selectedFeeRate: 5 });
    expect(shownAmount()).toBe('9 500 sats');
    expect(screen.getByText(chosenLine)).toBeTruthy();
  });

  it('is the one at the typed rate, up to 50 times the high rate', () => {
    renderSend({ typedRate: '50', highRate: 1 });
    expect(shownAmount()).toBe('5 000 sats');
    expect(screen.getByText(chosenLine)).toBeTruthy();
  });

  it.each([
    ['empty', '', 1],
    ['no number', 'x', 1],
    ['below the relay minimum', '0.01', 1],
    ['above the bound', '50.1', 1],
  ])('is the one at the standard rate for a rate that is %s', (_, typedRate, highRate) => {
    renderSend({ typedRate, highRate });
    expect(shownAmount()).toBe('9 800 sats');
    expect(screen.getByText(standardLine)).toBeTruthy();
  });

  it.each([undefined, '5'])('shows no amount while the fee rates are not known', typedRate => {
    renderSend({ typedRate, highRate: null });
    expect(shownAmount()).toBeNull();
    expect(screen.queryByText(standardLine)).toBeNull();
    expect(screen.queryByText(missingFunds)).toBeNull();
  });

  it.each([100, 101])('gives way to the missing funds at rate %s', selectedFeeRate => {
    renderSend({ selectedFeeRate });
    expect(shownAmount()).toBeNull();
    expect(screen.getByText(missingFunds)).toBeTruthy();
  });

  it.each([
    [
      90_000,
      'Some of your coins may already be used by an earlier transaction. Try again in about 10 minutes.',
    ],
    [300, missingFunds],
  ])('gives way to what is missing: %i sats in use', (value, said) => {
    const spendable = [coin('1', paymentAddress, 9_999)];
    const heldCoins = [coin('2', paymentAddress, value)];
    sendCoins.current = { ...settledCoins, spendable, held: 'unclear', heldCoins };
    onTestFinished(() => {
      sendCoins.current = null;
    });
    renderSend({
      selectedFeeRate: 100,
      recipients: [{ address: paymentAddress, amount: createMoney(9_999, 'BTC') }],
    });
    expect(screen.getByText(said)).toBeTruthy();
  });

  it('leaves a fixed amount as it is', () => {
    renderSend({ isSendingMax: false, selectedFeeRate: 5 });
    expect(shownAmount()).toBe('9 999 sats');
    expect(screen.queryByText(chosenLine)).toBeNull();
  });
});
