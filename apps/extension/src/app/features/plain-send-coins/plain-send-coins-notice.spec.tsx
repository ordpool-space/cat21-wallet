// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { isBefore } from '@tests/unit/document-order';
import { coinAssetLines, defaultCoinLink } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PlainSendCoinsNotice, PlainSendHeld, plainSendCopy } from './plain-send-coins-notice';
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

vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));
// Rune etchings resolve to nothing here, so a rune line links as the SDK's default does without one.
vi.mock('@app/features/cat21-confirmation/cat21-funding-notice', () => ({
  useRuneEtchingTxids: () => ({}),
}));

afterEach(cleanup);

function view(overrides: Partial<PlainSendCoinsView>): PlainSendCoinsView {
  return {
    status: 'ready',
    contentCheck: 'checked',
    spendable: [],
    keptOut: { assets: [], unknown: [], scanning: [] },
    retryScans: vi.fn(),
    isRetrying: false,
    refetchCoins: () => Promise.resolve(),
    ...overrides,
  };
}

function renderNotice(coins: PlainSendCoinsView) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <PlainSendCoinsNotice coins={coins} />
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
  it.todo('the kept-out line names the cause of each unchecked coin');
  it.todo('the available line reads "Unknown" with the reason and Try again, no number');
});
