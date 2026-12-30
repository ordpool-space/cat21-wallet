// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { isBefore } from '@tests/unit/document-order';
import { type OutputAnswers, mainnetIndexes, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { token } from 'leather-styles/tokens';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { readAgainInterval } from '@app/common/hooks/use-read-again-while-held';
import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import {
  assetDetails,
  coin,
  ordAnswers,
  palindromeSat,
  paymentAddress,
  twoRareSatNumbers,
} from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import {
  coinOutpoint,
  planPlainSendCoins,
} from '@app/features/plain-send-coins/plain-send-coins.model';
import type { CoinScan } from '@app/features/plain-send-coins/plain-send-coins.types';

import { BtcSendForm } from './btc-send-form';

/* HACK -- Cat21: the BTC send form opens only on a known balance and coin
   set; with either unread the page says the balance is unknown instead. The
   balance and coin queries are mocked at their boundary with the fields
   `toFetchState` reads; the form's hook and the page header are mocked as
   the page's collaborators, and the form itself is not rendered here. */

const balanceQuery = vi.hoisted(() => {
  const stub: { current: { error?: Error | null } } = { current: {} };
  return stub;
});
const coinQuery = vi.hoisted(() => {
  const stub: { current: { error?: Error | null } } = { current: {} };
  return stub;
});

vi.mock('@app/query/bitcoin/balance/btc-balance.query', () => ({
  useGetBtcAccountBalanceWithoutQuoteQuery: () => ({
    query: balanceQuery.current,
    lastFailure: balanceQuery.current.error,
  }),
}));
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
// The account's addresses load the signing libraries, which jsdom cannot run.
vi.mock('@app/services/accounts/use-account-addresses', () => ({
  useAccountAddresses: () => ({}),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));
vi.mock('@app/services/accounts/use-native-segwit-account-request', () => ({
  useNativeSegwitAccountRequest: () => ({ account: {} }),
}));
const useBtcSendForm = vi.hoisted(() => vi.fn());
vi.mock('./use-btc-send-form', () => ({ useBtcSendForm }));
// "Try again" reads the balances and coins again; the query client is the boundary.
const retryBtcReads = vi.hoisted(() => vi.fn());
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry: retryBtcReads }),
}));
// The form's fields, never rendered on these paths, load the signing libraries.
vi.mock('../../family/bitcoin/components/bitcoin-recipient-field', () => ({
  TransferRecipientField: () => null,
}));
vi.mock('../../family/bitcoin/components/bitcoin-send-max-button', () => ({
  BitcoinSendMaxButton: () => null,
}));
vi.mock('../../components/amount-field', () => ({ AmountField: () => null }));
vi.mock('../../components/send-fiat-value', () => ({ SendFiatValue: () => null }));
vi.mock('../../hooks/use-send-form-route-state', () => ({ useSendFormRouteState: () => ({}) }));
vi.mock('../../components/selected-asset-field', () => ({ SelectedAssetField: () => null }));
vi.mock('@app/common/made-for', () => ({
  useMadeFor: () => ({ accountId: 'aabbccdd:0', networkId: 'mainnet' }),
}));
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
// The kept-out line itself renders; its links read the network and the rune etchings.
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/features/cat21-confirmation/cat21-funding-notice', () => ({
  useRuneEtchingTxids: () => ({}),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));
const openInNewTab = vi.hoisted(() => vi.fn());
vi.mock('@app/common/utils/open-in-new-tab', () => ({ openInNewTab }));
vi.mock('@app/features/psbt-signer/hooks/use-signing-network', () => ({
  useSigningNetwork: () => ({ mode: 'mainnet' }),
}));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => undefined,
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
  vi.useRealTimers();
  useBtcSendForm.mockReset();
  openInNewTab.mockReset();
  vi.unstubAllGlobals();
});

/** What the form reads from `useBtcSendForm`, for the case it renders. */
function formHookResult() {
  return {
    balance: knownBalance.data.btc,
    calcMaxSpend: () => ({ spendableBitcoin: { toNumber: () => 0 } }),
    chooseTransactionFee: () => Promise.resolve(),
    currentNetwork: { chain: { bitcoin: { mode: 'mainnet' } } },
    formRef: { current: null },
    isSendingMax: false,
    onFormStateChange: vi.fn(),
    onSetIsSendingMax: vi.fn(),
    sendCoins: {
      status: 'ready',
      contentCheck: 'checked',
      spendable: [],
      keptOut: { assets: [], unknown: [], scanning: [] },
      unchecked: [],
    },
    validationSchema: undefined,
  };
}

function page() {
  return (
    <RadixTooltip.Provider>
      <MemoryRouter>
        <BtcSendForm />
      </MemoryRouter>
    </RadixTooltip.Provider>
  );
}
function renderPage() {
  return render(page());
}

describe('BtcSendForm', () => {
  it('says the balance is unknown while the balance is unread', () => {
    balanceQuery.current = failedRead;
    coinQuery.current = knownCoins;
    renderPage();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeTruthy();
  });

  it('says the coins are unknown while they are unread, even with a known balance', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = failedRead;
    renderPage();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown).textContent).toContain(
      'Coins unknown'
    );
    expect(useBtcSendForm).not.toHaveBeenCalled();
  });

  it('opens the form on the known balance once balance and coins are known', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    useBtcSendForm.mockReturnValue(formHookResult());
    renderPage();
    expect(screen.getByTestId(SendCryptoAssetSelectors.SendForm)).toBeTruthy();
    expect(useBtcSendForm).toHaveBeenCalledWith(knownBalance.data.btc, false);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeNull();
  });

  it('offers no "Reject": a wallet screen has no request to answer', () => {
    balanceQuery.current = failedRead;
    coinQuery.current = knownCoins;
    renderPage();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceReject)).toBeNull();
  });

  // HACK -- Cat21: the CTA waits for the plain send's coins (`plainSendCta`).
  it('holds Continue with "Checking your coins…" while coins are scanned', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: { ...result.sendCoins, status: 'checking' },
    });
    renderPage();
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    expect(cta.textContent).toBe('Checking your coins…');
    expect(cta.hasAttribute('disabled')).toBe(true);
  });

  // HACK -- Cat21: "Available balance" is what the send can pay from.
  it('shows the spendable coins as the available balance, not the account balance', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: { ...result.sendCoins, spendable: [{ txid: 'aa', vout: 0, value: 5_000 }] },
    });
    renderPage();
    expect(screen.getByText('5 000 sats')).toBeTruthy();
    expect(screen.queryByText('12 345 sats')).toBeNull();
  });

  it('shows no available number while the coins are checked', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: {
        ...result.sendCoins,
        status: 'checking',
        spendable: [{ txid: 'aa', vout: 0, value: 5_000 }],
      },
    });
    renderPage();
    expect(screen.getByText('Checking…')).toBeTruthy();
    expect(screen.queryByText(/BTC$|\d\ssats$/u)).toBeNull();
  });

  it('shows "Unknown" as the available balance when the coins could not be read', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: { ...result.sendCoins, status: 'coins-unknown' },
    });
    renderPage();
    expect(screen.getByText('Unknown')).toBeTruthy();
    expect(screen.queryByText(/BTC$|\d\ssats$/u)).toBeNull();
  });

  it('shows the unchecked coins as the available balance on a network without indexes', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: {
        ...result.sendCoins,
        contentCheck: 'not-checkable',
        spendable: [{ txid: 'aa', vout: 0, value: 7_000 }],
      },
    });
    renderPage();
    expect(screen.getByText('7 000 sats')).toBeTruthy();
  });

  // HACK -- Cat21: the warnings are read before the CTA.
  it.each([
    [
      'the kept-out line',
      {
        keptOut: {
          assets: [
            {
              coin: { txid: 'bb', vout: 0, value: 9_000, address: 'bc1q', path: '', keyOrigin: '' },
              assets: {
                inscriptionIds: [`${'ab'.repeat(32)}i0`],
                runeNames: [],
                catIds: [],
                cats: [],
                catSat: null,
                rareSat: null,
                runeBalances: null,
                rareSats: [],
                incomplete: false,
              },
            },
          ],
          unknown: [],
          scanning: [],
        },
      },
      SendCryptoAssetSelectors.PlainSendKeptOutAsset,
    ],
    [
      'the "can’t be checked" notice',
      { contentCheck: 'not-checkable' },
      SendCryptoAssetSelectors.PlainSendNotCheckable,
    ],
  ])('shows %s before Continue', (_label, sendCoins, warningTestId) => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({ ...result, sendCoins: { ...result.sendCoins, ...sendCoins } });
    renderPage();
    const warning = screen.getByTestId(warningTestId);
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    expect(isBefore(warning, cta)).toBe(true);
  });

  it('offers Continue once the coins are settled, unchecked ones included', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: {
        ...result.sendCoins,
        contentCheck: 'not-checkable',
        spendable: [coin('8', paymentAddress, 8_000)],
      },
    });
    renderPage();
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    expect(cta.textContent).toBe('Continue');
    expect(cta.hasAttribute('disabled')).toBe(false);
  });

  it.each([
    ['sent', 'Your coins are in use', /^Some of your coins are used by a transaction/u],
    ['unclear', 'Your coins may be in use', /^Some of your coins may already be used/u],
  ])('says on the button and before it that all coins are in use (%s)', (held, label, line) => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockImplementation(() => ({
      ...result,
      sendCoins: { ...result.sendCoins, held },
    }));
    renderPage();
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    expect(cta.textContent).toBe(label);
    expect(cta.hasAttribute('disabled')).toBe(true);
    const said = screen.getByTestId(SendCryptoAssetSelectors.PlainSendHeldCoins);
    expect(said.textContent).toMatch(line);
    expect(isBefore(said, cta)).toBe(true);
  });

  it('holds the button with the reason while no coin pays for a send, and opens it once one does', () => {
    vi.useFakeTimers();
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    const spendable: OwnedUtxo[] = [];
    const readAgain = vi.fn(() => {
      spendable.push(coin('8', paymentAddress, 8_000));
      return Promise.resolve();
    });
    useBtcSendForm.mockImplementation(() => ({
      ...result,
      sendCoins: { ...result.sendCoins, spendable: [...spendable], readAgain },
    }));
    const { rerender } = renderPage();
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    expect(cta.textContent).toBe('No bitcoin to spend');
    expect(cta.hasAttribute('disabled')).toBe(true);

    act(() => void vi.advanceTimersByTime(readAgainInterval));
    expect(readAgain).toHaveBeenCalledTimes(1);
    // The answer of the read renders the page.
    rerender(page());
    expect(cta.textContent).toBe('Continue');
    expect(cta.hasAttribute('disabled')).toBe(false);

    // Covered: the coins are not read again.
    act(() => void vi.advanceTimersByTime(3 * readAgainInterval));
    expect(readAgain).toHaveBeenCalledTimes(1);
  });

  it('says why the payment coins could not be read beside the held button, with "Try again"', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const retry = vi.fn();
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: {
        ...result.sendCoins,
        status: 'coins-unknown',
        coinsUnknown: {
          state: 'unknown',
          errorMessage: 'utxos: HTTP 503',
          isRetrying: false,
          retry,
        },
      },
    });
    renderPage();
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownReason).textContent).toBe(
      'Reason: utxos: HTTP 503'
    );
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceRetry));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn).hasAttribute('disabled')
    ).toBe(true);
  });

  // HACK -- Cat21: the fields end above the footer, however tall its notice is.
  const failed = { bucket: 'failed' };
  it.each([
    ['has its usual height without a notice', {}, false],
    ['says that the coins could not be read', { coinsUnknown: { state: 'unknown' } }, true],
    ['says that coins are in use', { held: 'sent' }, true],
    ['says that coins can’t be checked', { contentCheck: 'not-checkable' }, true],
    [
      'names what a coin that is kept out carries',
      {
        keptOut: {
          assets: [{ coin: coin('9', paymentAddress, 9_000), assets: assetDetails.inscription }],
          unknown: [],
          scanning: [],
        },
      },
      true,
    ],
    [
      'names a coin that is kept out',
      {
        keptOut: {
          assets: [],
          unknown: [{ coin: coin('9', paymentAddress, 9_000), reason: 'a', pick: failed }],
          scanning: [],
        },
      },
      true,
    ],
  ])('keeps the fields clear of a footer that %s', (_label, sendCoins, isBelow) => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({ ...result, sendCoins: { ...result.sendCoins, ...sendCoins } });
    renderPage();
    const [fields, footer] = screen.getByTestId(SendCryptoAssetSelectors.SendForm).children;
    expect(footer.contains(screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn))).toBe(
      true
    );
    // Below the fields the footer takes its own height. Over them it takes the space they keep free.
    expect(footer.className).toContain(isBelow ? 'pos_relative' : 'pos_absolute');
    expect(fields.getAttribute('style')).toBe(
      isBelow ? 'margin-bottom: 0px;' : `margin-bottom: ${token('sizes.footerHeight')};`
    );
  });

  // HACK -- Cat21: what a kept-out coin carries, from the indexes' own answers.
  /** Renders the form over one payment coin, scanned by the real scan over the given answers. */
  async function renderOverScannedCoin(answers: OutputAnswers) {
    const keptCoin = coin('9', paymentAddress, 9_000);
    vi.stubGlobal('fetch', ordOutputFetch({ [coinOutpoint(keptCoin)]: answers }));
    // A rejected scan is a failed one, as the plain send's scan query has it.
    const scan = await classifyOutpointAt(coinOutpoint(keptCoin), mainnetIndexes).then(
      (classification): CoinScan => ({ state: 'scanned', classification }),
      (error: unknown): CoinScan => ({ state: 'failed', reason: String(error) })
    );
    const sendCoins = planPlainSendCoins({
      coinSet: 'known',
      coins: [keptCoin],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: () => scan,
    });
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    useBtcSendForm.mockReturnValue({ ...formHookResult(), sendCoins });
    renderPage();
    return sendCoins;
  }

  it('keeps out a coin whose answers name no address, as content that could not be checked, before Continue', async () => {
    const sendCoins = await renderOverScannedCoin(ordAnswers.withoutAddress);
    expect(sendCoins.spendable).toEqual([]);
    expect(sendCoins.keptOut.unknown).toHaveLength(1);
    const heading = screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutHeading);
    expect(heading.textContent).toBe('Kept out of this payment: its contents could not be checked');
    expect(isBefore(heading, screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn))).toBe(
      true
    );
  });

  it('names each rare sat of a kept-out coin on its own line, linked to its sat, before Continue', async () => {
    const sendCoins = await renderOverScannedCoin(ordAnswers.twoRareSats);
    expect(sendCoins.spendable).toEqual([]);
    const lines = screen.getAllByTestId(SendCryptoAssetSelectors.PlainSendKeptOutAsset);
    expect(lines).toHaveLength(2);
    lines.forEach(line => fireEvent.click(line));
    expect(openInNewTab.mock.calls.map(([href]) => href)).toEqual(
      twoRareSatNumbers.map(sat => expect.stringMatching(new RegExp(`/sat/${sat}$`, 'u')))
    );
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    lines.forEach(line => expect(isBefore(line, cta)).toBe(true));
  });

  it('names a rare palindrome on a kept-out coin with the SDK line, linked to its sat, before Continue', async () => {
    // Mainnet counts rare palindromes always (`contentIndexEndpoints`).
    const sendCoins = await renderOverScannedCoin(ordAnswers.palindromeMainnet);
    expect(sendCoins.spendable).toEqual([]);
    const [line] = screen.getAllByTestId(SendCryptoAssetSelectors.PlainSendKeptOutAsset);
    expect(line.textContent).toBe(`Rare sat: 3D palindrome ${palindromeSat}`);
    fireEvent.click(line);
    expect(openInNewTab).toHaveBeenLastCalledWith(
      expect.stringMatching(new RegExp(`/sat/${palindromeSat}$`, 'u'))
    );
    expect(isBefore(line, screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn))).toBe(
      true
    );
  });

  it('keeps out a partly scanned coin (full ord sends runes: null) with the SDK heading, its inscription and the unchecked rest, before Continue', async () => {
    const sendCoins = await renderOverScannedCoin(ordAnswers.inscribedWithoutRuneIndex);
    expect(sendCoins.spendable).toEqual([]);
    const heading = screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutHeading);
    expect(heading.textContent).toBe(
      'Kept out of this payment: its contents could not be fully checked'
    );
    const lines = screen.getAllByTestId(SendCryptoAssetSelectors.PlainSendKeptOutAsset);
    expect(lines.map(line => line.textContent)).toEqual([
      'Inscription abababab…abababi0',
      'Other content on this coin could not be checked',
    ]);
    const cta = screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    expect(isBefore(heading, cta)).toBe(true);
    lines.forEach(line => expect(isBefore(line, cta)).toBe(true));
  });
});

describe('BtcSendForm: Available balance while a coin is unchecked', () => {
  it('reads "Unknown" with the reason and Try again, no number', () => {
    balanceQuery.current = knownBalance;
    coinQuery.current = knownCoins;
    const held = {
      txid: 'cc',
      vout: 0,
      value: 1_234_567,
      address: 'bc1q',
      path: '',
      keyOrigin: '',
    };
    const cause = 'cat21-ord answered HTTP 503';
    const result = formHookResult();
    useBtcSendForm.mockReturnValue({
      ...result,
      sendCoins: {
        ...result.sendCoins,
        spendable: [{ txid: 'aa', vout: 0, value: 7_000 }],
        keptOut: {
          assets: [],
          unknown: [{ coin: held, reason: cause, pick: { bucket: 'failed' } }],
          scanning: [],
        },
        unchecked: [{ coin: held, cause }],
      },
    });
    renderPage();
    expect(screen.getByTestId('plain-send-available-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutCause).textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(screen.getByText('Unknown')).toBeTruthy();
    expect(screen.queryByText(/BTC$|\d\ssats$/u)).toBeNull();
    fireEvent.click(screen.getByTestId('plain-send-available-unchecked-retry'));
    expect(retryBtcReads).toHaveBeenCalledTimes(1);
  });
});
