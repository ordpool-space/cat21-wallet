// @vitest-environment jsdom
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { isBefore } from '@tests/unit/document-order';
import { coinAssetLines, defaultCoinLink } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';

import type { HeldAs } from '@shared/cat21/spent-outpoints';

import { readAgainInterval } from '@app/common/hooks/use-read-again-while-held';

import {
  PlainSendAvailableBalance,
  PlainSendCoinsNotice,
  PlainSendHeld,
  plainSendCopy,
} from './plain-send-coins-notice';
import {
  assetClasses,
  assetDetails,
  coin,
  paymentAddress,
  unnamedAssetDetail,
} from './plain-send-coins.fixtures';
import type { PlainSendCoinsView } from './use-plain-send-coins';

/**
 * The kept-out line before a plain send's CTA names what is on each coin the
 * send keeps out, in the SDK's words (`coinAssetLines`), and says when a coin's
 * content is unknown, with Retry. A gate and its justification are two tests:
 * the filter is pinned in `plain-send-consumers.spec.tsx`, the words here.
 */

vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => null,
}));
vi.mock('@app/features/psbt-signer/hooks/use-signing-network', () => ({
  useSigningNetwork: () => ({ mode: 'mainnet' }),
}));
vi.mock('@leather.io/services', () => ({}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));
// Rune etchings resolve to nothing here, so a rune line links as the SDK's default does without one.
vi.mock('@app/features/cat21-confirmation/cat21-funding-notice', () => ({
  useRuneEtchingTxids: () => ({}),
}));

const readFailedBtcReads = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('@app/query/common/account-balance/retry-failed-btc-reads', () => ({ readFailedBtcReads }));

afterEach(cleanup);

function view(overrides: Partial<PlainSendCoinsView>): PlainSendCoinsView {
  return {
    status: 'ready',
    contentCheck: 'checked',
    spendable: [],
    keptOut: { assets: [], unknown: [], scanning: [] },
    unchecked: [],
    retryScans: vi.fn(),
    isReadAgain: false,
    refetchCoins: () => Promise.resolve(),
    readAgain: () => Promise.resolve(),
    coinsUnknown: null,
    held: null,
    heldCoins: [],
    ...overrides,
  };
}

function renderNotice(coins: PlainSendCoinsView, isUseSaid = false) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <PlainSendCoinsNotice coins={coins} isUseSaid={isUseSaid} />
    </QueryClientProvider>
  );
}

describe('the kept-out line', () => {
  it.each(assetClasses)('names the %s on a kept-out coin with the SDK words', assetClass => {
    const assets = assetDetails[assetClass];
    renderNotice(
      view({
        keptOut: {
          assets: [{ coin: coin('2', paymentAddress, 90_000), assets }],
          unknown: [],
          scanning: [],
        },
      })
    );
    const expected = coinAssetLines(assets, {
      linkFor: (kind, ref) => defaultCoinLink(kind, ref, () => null),
    }).map(line => line.text);
    const shown = screen
      .getAllByTestId(SendCryptoAssetSelectors.PlainSendKeptOutAsset)
      .map(node => node.textContent);
    expect(shown).toEqual(expected);
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutHeading).textContent).toBe(
      'Kept out of this payment: it carries assets'
    );
  });

  it('says a coin whose scan failed could not be checked, with Retry', () => {
    const coins = view({
      keptOut: {
        assets: [],
        unknown: [
          {
            coin: coin('5', paymentAddress, 1_000),
            reason: 'ord answered HTTP 503',
            pick: { bucket: 'failed' },
          },
        ],
        scanning: [],
      },
    });
    renderNotice(coins);
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutHeading).textContent).toBe(
      'Kept out of this payment: its contents could not be checked'
    );
    // A failed content scan is not the cat probe: no "could not be checked" count.
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PlainSendKeptOutCause)).toBeNull();
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutRetry));
    expect(coins.retryScans).toHaveBeenCalledTimes(1);
  });

  it('says a coin whose scan named nothing carries assets that could not be named, with Retry', () => {
    renderNotice(
      view({
        keptOut: {
          assets: [],
          unknown: [
            {
              coin: coin('6', paymentAddress, 1_000),
              reason: 'The scan found assets it could not name.',
              pick: { bucket: 'assets', assets: unnamedAssetDetail },
            },
          ],
          scanning: [],
        },
      })
    );
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutHeading).textContent).toBe(
      'Kept out of this payment: it carries assets that could not be named'
    );
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutRetry)).toBeTruthy();
  });

  it('says the coins cannot be checked on a network without indexes', () => {
    renderNotice(view({ contentCheck: 'not-checkable' }));
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendNotCheckable).textContent).toBe(
      plainSendCopy.notCheckable
    );
  });

  it('shows nothing when no coin is kept out on a network with indexes', () => {
    renderNotice(view({}));
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PlainSendKeptOut)).toBeNull();
  });
});

describe('coins a transaction of this wallet holds', () => {
  const waiting = 'Some of your coins are used by a transaction that is still waiting for a block.';
  const maybe = 'Some of your coins may already be used by an earlier transaction.';
  const free = [coin('1', paymentAddress, 9_000)];
  const heldCoins = [coin('2', paymentAddress, 90_000)];
  function said() {
    return screen.queryByTestId(SendCryptoAssetSelectors.PlainSendHeldCoins)?.textContent ?? null;
  }

  it.each<[HeldAs, OwnedUtxo[], string]>([
    ['sent', free, `${waiting} This send leaves them out.`],
    ['unclear', free, `${maybe} This send leaves them out.`],
    ['soon-free', free, `${maybe} This send leaves them out.`],
    ['sent', [], `${waiting} Try again once it is confirmed.`],
    ['unclear', [], `${maybe} Try again in about 10 minutes.`],
  ])('are named as left out (%s)', (held, spendable, line) => {
    renderNotice(view({ spendable, held, heldCoins }));
    expect(said()).toBe(line);
  });

  it('are named beside the coins kept out for what they carry', () => {
    const inscribed = { coin: coin('3', paymentAddress, 90_000), assets: assetDetails.inscription };
    const keptOut = { assets: [inscribed], unknown: [], scanning: [] };
    renderNotice(view({ spendable: free, held: 'sent', heldCoins, keptOut }));
    expect(said()).toBe(`${waiting} This send leaves them out.`);
    expect(screen.getAllByTestId(SendCryptoAssetSelectors.PlainSendKeptOutHeading)).toHaveLength(1);
  });

  it('are named once: not where the screen gives them as its reason, nor without one', () => {
    renderNotice(view({ spendable: free, held: 'sent', heldCoins }), true);
    expect(said()).toBeNull();
    cleanup();
    renderNotice(view({ spendable: free }));
    expect(said()).toBeNull();
  });

  it.each<[HeldAs | null, string, string | null]>([
    ['sent', `${waiting} Try again once it is confirmed.`, null],
    [null, 'Available balance insufficient', `${waiting} This send leaves them out.`],
  ])('are the reason for a shortfall, or named beside it', (held, reason, line) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PlainSendHeld
          coins={view({ spendable: free, held: 'sent', heldCoins })}
          hold={{ kind: 'shortfall', held }}
          onReject={null}
        />
      </QueryClientProvider>
    );
    expect(screen.getByText(reason)).toBeTruthy();
    expect(said()).toBe(line);
  });
});

describe('a plain send held while its coins are not settled', () => {
  function renderHeld(coins: PlainSendCoinsView, onReject: (() => void) | null) {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <PlainSendHeld coins={coins} hold={{ kind: 'coins' }} onReject={onReject} />
      </QueryClientProvider>
    );
  }

  it('says the coins are being checked, even with nothing kept out yet', () => {
    renderHeld(view({ status: 'checking' }), null);
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendChecking).textContent).toBe(
      'Checking your coins…'
    );
    // A wallet screen has no request to reject.
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceReject)).toBeNull();
  });

  it('says why a send cannot be priced (a recipient that is not an address)', () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <PlainSendHeld
          coins={view({})}
          hold={{
            kind: 'invalid',
            reason: 'The recipient address is not a valid bitcoin address.',
          }}
          onReject={vi.fn()}
        />
      </QueryClientProvider>
    );
    expect(screen.getByText('The recipient address is not a valid bitcoin address.')).toBeTruthy();
    expect(screen.queryByTestId(SendCryptoAssetSelectors.PlainSendChecking)).toBeNull();
  });

  it('says the coins could not be read, and a site request can be rejected', () => {
    const onReject = vi.fn();
    renderHeld(view({ status: 'coins-unknown' }), onReject);
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendChecking).textContent).toBe(
      plainSendCopy.coinsUnknown
    );
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceReject));
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it('says why the coins could not be read, and reads them again on "Try again" and by itself', () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const coinsUnknown = {
      state: 'unknown' as const,
      errorMessage: 'https://api.ordpool.space/api/address/bc1q answered HTTP 503',
      isRetrying: false,
      retry,
    };
    renderHeld(view({ status: 'coins-unknown', coinsUnknown }), null);
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownReason).textContent).toBe(
      'Reason: https://api.ordpool.space answered HTTP 503'
    );
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    expect(tryAgain.getAttribute('aria-busy')).toBe('false');
    fireEvent.click(tryAgain);
    expect(retry).toHaveBeenCalledTimes(1);

    expect(readFailedBtcReads).not.toHaveBeenCalled();
    vi.advanceTimersByTime(readAgainInterval);
    expect(readFailedBtcReads).toHaveBeenCalledTimes(1);
    cleanup();
    renderHeld(
      view({ status: 'coins-unknown', coinsUnknown: { ...coinsUnknown, isRetrying: true } }),
      null
    );
    expect(screen.getByRole('button', { name: 'Try again' }).getAttribute('aria-busy')).toBe(
      'true'
    );
    vi.useRealTimers();
  });

  it('a site request: the held line and the kept-out coins come before Reject', () => {
    renderHeld(
      view({
        status: 'checking',
        keptOut: {
          assets: [{ coin: coin('2', paymentAddress, 90_000), assets: assetDetails.inscription }],
          unknown: [],
          scanning: [],
        },
      }),
      vi.fn()
    );
    const reject = screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceReject);
    for (const warning of [
      screen.getByTestId(SendCryptoAssetSelectors.PlainSendChecking),
      screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOut),
    ]) {
      expect(isBefore(warning, reject)).toBe(true);
    }
  });
});

describe('the plain send while a coin is unchecked', () => {
  const held = coin('7', paymentAddress, 1_234_567);
  const cause = 'cat21-ord answered HTTP 503';
  function uncheckedView() {
    return view({
      keptOut: {
        assets: [],
        unknown: [{ coin: held, reason: cause, pick: { bucket: 'failed' } }],
        scanning: [],
      },
      unchecked: [{ coin: held, cause }],
    });
  }

  it('the kept-out line names the cause of each unchecked coin', () => {
    renderNotice(uncheckedView());
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutCause).textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
  });

  it('the available line reads "Unknown" with the reason and Try again, no number', () => {
    const client = new QueryClient();
    const refetch = vi.spyOn(client, 'refetchQueries');
    render(
      <QueryClientProvider client={client}>
        <RadixTooltip.Provider>
          <PlainSendAvailableBalance coins={uncheckedView()} isPrivate={false} />
        </RadixTooltip.Provider>
      </QueryClientProvider>
    );
    expect(document.body.textContent).toContain('Unknown');
    expect(document.body.textContent).not.toMatch(/BTC|\d\ssats|\d\.\d/u);
    expect(screen.getByTestId('plain-send-available-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    fireEvent.click(screen.getByTestId('plain-send-available-unchecked-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('the available line shows the spendable total when no coin is unchecked', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RadixTooltip.Provider>
          <PlainSendAvailableBalance
            coins={view({ spendable: [coin('8', paymentAddress, 12_345)] })}
            isPrivate={false}
          />
        </RadixTooltip.Provider>
      </QueryClientProvider>
    );
    expect(document.body.textContent).toMatch(/12\s345\ssats/u);
    expect(screen.queryByTestId('plain-send-available-unchecked-reason')).toBeNull();
  });
});
