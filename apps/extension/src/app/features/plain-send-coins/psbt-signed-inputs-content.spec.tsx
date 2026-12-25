// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { isBefore } from '@tests/unit/document-order';
import { type OutputAnswers, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { openWindow } from '@tests/unit/scrolled-window';
import { type UtxoClassification, coinAssetLines, defaultCoinLink } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcSignPsbt } from '@app/pages/rpc-sign-psbt/rpc-sign-psbt';

import type { classifyOutpointAt } from './classify-coin';
import { plainSendCopy } from './plain-send-coins-notice';
import {
  assetDetails,
  cleanScan,
  hasAssets,
  ordAnswers,
  twoRareSatNumbers,
} from './plain-send-coins.fixtures';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * A site's signPsbt names what sits on each input the wallet signs, on both of
 * its paths: sign only, and sign and broadcast (`broadcast: true`, which skips
 * the broadcast-time taproot dialog). It names and never blocks. The page's
 * request, the signer's PSBT parsing and the account's payers are mocked as
 * the page's collaborators; the content scan (`classifyOutpointAt`) at its IO
 * boundary.
 */

const INSCRIBED = 'a'.repeat(64);
const PLAIN = 'b'.repeat(64);
const FAILED = 'c'.repeat(64);
const NOT_SIGNED = 'd'.repeat(64);
const WSH_POLICY = 'e'.repeat(64);
const OWN_UNSIGNED = 'f'.repeat(64);

const mocks = vi.hoisted(() => ({
  broadcast: false,
  mode: 'mainnet',
  scans: new Map<string, unknown>(),
  /** A scan answered by the real scan over the indexes' answers (`ordOutputFetch`). */
  viaOrd: 'via-ord',
}));

vi.mock('@app/pages/rpc-sign-psbt/use-rpc-sign-psbt', () => ({
  useRpcSignPsbt: () => ({
    broadcast: mocks.broadcast,
    descriptor: undefined,
    indexesToSign: undefined,
    isBroadcasting: false,
    onSignPsbt: () => undefined,
    onCancel: () => undefined,
    origin: 'https://site.example',
    psbtHex: '00',
  }),
}));
vi.mock('@app/features/psbt-signer/hooks/use-psbt-signer', () => ({
  usePsbtSigner: () => ({ getRawPsbt: () => undefined, getPsbtAsTransaction: () => ({}) }),
}));
vi.mock('@app/features/psbt-signer/hooks/use-psbt-details', () => ({
  usePsbtDetails: () => ({
    fee: 0,
    psbtInputs: [
      {
        address: 'bc1q-payment',
        index: 0,
        toSign: true,
        txid: INSCRIBED,
        value: 1,
      },
      { address: 'bc1p-ordinals', index: 1, toSign: true, txid: PLAIN, value: 1 },
      { address: 'bc1q-payment', index: 2, toSign: true, txid: FAILED, value: 1 },
      {
        address: 'bc1q-site',
        index: 0,
        toSign: false,
        txid: NOT_SIGNED,
        value: 1,
      },
      // The wallet signs it, but the PSBT names no outpoint for it.
      { address: 'bc1q-payment', toSign: true, txid: '', value: 1 },
      // Signed through the wsh descriptor: the signer does not mark it (position 5).
      {
        address: 'bc1q-wsh-policy',
        index: 0,
        toSign: false,
        txid: WSH_POLICY,
        value: 1,
      },
      // On the wallet's own ordinals address, not signed by this request.
      {
        address: 'bc1p-ordinals',
        index: 3,
        toSign: false,
        txid: OWN_UNSIGNED,
        value: 1,
      },
    ],
    psbtOutputs: [],
    shouldDefaultToAdvancedView: false,
  }),
}));
// The coins are on the network; what the review refuses is proven in psbt-signer.spec.tsx.
vi.mock('@app/features/psbt-signer/hooks/use-psbt-signing-review', () => ({
  usePsbtSigningReview: () => ({
    ownInputs: [],
    coins: {
      coinOf: () => ({ state: 'found' }),
      isReading: false,
      isReadingCoin: () => false,
      isReadingAgain: false,
      readAgain: () => undefined,
      readAt: 1,
    },
    standing: { isReading: false, note: null, readAgain: () => undefined, isReadingAgain: false },
    refusal: null,
    canReadAgain: false,
    fee: 'known',
    approvedCoins: [],
    isReadingAddresses: false,
    fastestRate: { rate: null, isReading: false },
    highFeeComparison: 'reading',
    shown: {
      amounts: { groups: [], ownRules: [], unsigned: [], sent: 0n },
      change: { open: null, assets: [], info: [] },
      unknownFee: null,
      highFee: null,
    },
  }),
}));
vi.mock('@app/features/psbt-signer/hooks/use-descriptor-psbt-details', () => ({
  useDescriptorPsbtDetails: () => ({ hasDisallowedSighash: false, signedInputIndexes: [5] }),
}));
vi.mock('@leather.io/bitcoin', () => ({ getPsbtTxInputs: () => [], getPsbtTxOutputs: () => [] }));
vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitIndexZeroPayer: () => ({ address: 'bc1q-payment' }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootIndexZeroPayer: () => ({ address: 'bc1p-ordinals' }),
}));
vi.mock('@app/query/common/compliance-checker/compliance-checker.query', () => ({
  useBreakOnNonCompliantEntity: () => undefined,
}));
// No earlier transaction; psbt-signer.spec.tsx has those.
vi.mock('@app/query/bitcoin/transaction/use-earlier-tries', () => ({
  useEarlierTries: () => ({ found: 'none', isReading: false }),
}));
vi.mock('@app/routes/hooks/use-on-tab-closed', () => ({ useOnOriginTabClose: () => undefined }));
vi.mock('@app/features/container/headers/popup.header', () => ({ PopupHeader: () => null }));
vi.mock('@app/features/psbt-signer/components', () => {
  function none() {
    return null;
  }
  return {
    PsbtDescriptorPolicy: none,
    PsbtInputsAndOutputs: none,
    PsbtInputsOutputsTotals: none,
    PsbtRequestDetailsLayout: ({ children }: { children: unknown }) => children,
    PsbtRequestFee: none,
    PsbtRequestAdvice: none,
    PsbtRequestHeader: none,
    PsbtRequestRaw: none,
    PsbtWhatCanChange: none,
  };
});
vi.mock('@app/store/networks/networks.selectors', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: mocks.mode } } }),
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: mocks.mode } } }),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));
vi.mock('./classify-coin', async importOriginal => {
  const real = await importOriginal<{ classifyOutpointAt: typeof classifyOutpointAt }>();
  return {
    classifyOutpointAt: (...args: Parameters<typeof classifyOutpointAt>) => {
      const answer = mocks.scans.get(args[0]);
      if (answer === mocks.viaOrd) return real.classifyOutpointAt(...args);
      return answer ? Promise.resolve(answer) : Promise.reject(new Error('ord answered HTTP 503'));
    },
  };
});
const openInNewTab = vi.hoisted(() => vi.fn());
vi.mock('@app/common/utils/open-in-new-tab', () => ({ openInNewTab }));

const inscribed: UtxoClassification = hasAssets(assetDetails.inscription);

beforeEach(() => {
  openWindow();
  mocks.mode = 'mainnet';
  mocks.scans = new Map<string, unknown>([
    [`${INSCRIBED}:0`, inscribed],
    [`${PLAIN}:1`, cleanScan],
    [`${WSH_POLICY}:0`, cleanScan],
    [`${OWN_UNSIGNED}:3`, cleanScan],
  ]);
});
afterEach(() => {
  cleanup();
  openInNewTab.mockReset();
  vi.unstubAllGlobals();
});

/** The first signed input (`INSCRIBED`) scanned by the real scan over `answers`. */
function scanFirstInputVia(answers: OutputAnswers) {
  mocks.scans.set(`${INSCRIBED}:0`, mocks.viaOrd);
  vi.stubGlobal('fetch', ordOutputFetch({ [`${INSCRIBED}:0`]: answers }));
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RpcSignPsbt />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe.each([false, true])('the signPsbt dialog, broadcast: %s', broadcast => {
  beforeEach(() => {
    mocks.broadcast = broadcast;
  });

  it('names what each input the wallet signs carries', async () => {
    renderPage();
    const expected = coinAssetLines(assetDetails.inscription, {
      linkFor: (kind, ref) => defaultCoinLink(kind, ref, () => null),
    }).map(line => line.text);
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId(SendCryptoAssetSelectors.PsbtSignedInputAsset)
          .map(node => node.textContent)
      ).toEqual(expected)
    );
    const section = screen.getByTestId(SendCryptoAssetSelectors.PsbtSignedInputContent);
    expect(section.textContent).toContain(plainSendCopy.plain);
    // An input the site signs itself is not the wallet's to name.
    expect(section.textContent).not.toContain(NOT_SIGNED.slice(0, 8));
    // The descriptor's input and the wallet's own unsigned input are named too.
    expect(section.querySelector(`[title="${WSH_POLICY}:0"]`)).not.toBeNull();
    expect(section.querySelector(`[title="${OWN_UNSIGNED}:3"]`)).not.toBeNull();
    // Naming never blocks: Confirm stays live.
    expect(screen.getByTestId('sign-psbt-confirm-button').hasAttribute('disabled')).toBe(false);
  });

  it('shows what the coins carry before the Confirm button', async () => {
    renderPage();
    const section = await screen.findByTestId(SendCryptoAssetSelectors.PsbtSignedInputContent);
    const confirm = screen.getByTestId('sign-psbt-confirm-button');
    expect(isBefore(section, confirm)).toBe(true);
  });

  it('says "Content unknown" for an input whose scan failed or whose outpoint is not named', async () => {
    renderPage();
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId(SendCryptoAssetSelectors.PsbtSignedInputUnknown)
          .map(node => node.textContent)
      ).toEqual([plainSendCopy.contentUnknown, plainSendCopy.contentUnknown])
    );
  });

  it('says each named input cannot be checked on a network without indexes', () => {
    mocks.mode = 'testnet';
    renderPage();
    expect(
      screen.getAllByTestId(SendCryptoAssetSelectors.PsbtSignedInputNotCheckable)
    ).toHaveLength(5);
    // The input without an outpoint stays "Content unknown" there too.
    expect(screen.getAllByTestId(SendCryptoAssetSelectors.PsbtSignedInputUnknown)).toHaveLength(1);
  });

  it('names each rare sat of an input on its own line, linked to its sat, before Confirm', async () => {
    scanFirstInputVia(ordAnswers.twoRareSats);
    renderPage();
    const lines = await screen.findAllByTestId(SendCryptoAssetSelectors.PsbtSignedInputAsset);
    expect(lines).toHaveLength(2);
    lines.forEach(line => fireEvent.click(line));
    expect(openInNewTab.mock.calls.map(([href]) => href)).toEqual(
      twoRareSatNumbers.map(sat => expect.stringMatching(new RegExp(`/sat/${sat}$`, 'u')))
    );
    const confirm = screen.getByTestId('sign-psbt-confirm-button');
    lines.forEach(line => expect(isBefore(line, confirm)).toBe(true));
  });

  it('for an input whose full ord sends runes: null, names its inscription and says the rest could not be checked, before Confirm', async () => {
    scanFirstInputVia(ordAnswers.inscribedWithoutRuneIndex);
    renderPage();
    const heading = await screen.findByTestId(SendCryptoAssetSelectors.PsbtSignedInputHeading);
    expect(heading.textContent).toBe(
      'This payment uses a coin whose contents could not be checked'
    );
    expect(
      screen
        .getAllByTestId(SendCryptoAssetSelectors.PsbtSignedInputAsset)
        .map(line => line.textContent)
    ).toEqual(['Inscription abababab…abababi0', 'Other content on this coin could not be checked']);
    const confirm = screen.getByTestId('sign-psbt-confirm-button');
    expect(isBefore(heading, confirm)).toBe(true);
    // Naming never blocks: Confirm stays live.
    expect(confirm.hasAttribute('disabled')).toBe(false);
  });
});
