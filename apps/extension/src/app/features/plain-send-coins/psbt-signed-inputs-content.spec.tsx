// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { type UtxoClassification, coinAssetLines, defaultCoinLink } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcSignPsbt } from '@app/pages/rpc-sign-psbt/rpc-sign-psbt';

import { plainSendCopy } from './plain-send-coins-notice';
import { assetDetails, cleanScan, hasAssets } from './plain-send-coins.fixtures';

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
    addressNativeSegwitTotal: 0,
    addressTaprootTotal: 0,
    fee: 0,
    isPsbtMutable: false,
    psbtInputs: [
      {
        address: 'bc1q-payment',
        index: 0,
        isMutable: false,
        toSign: true,
        txid: INSCRIBED,
        value: 1,
      },
      { address: 'bc1p-ordinals', index: 1, isMutable: false, toSign: true, txid: PLAIN, value: 1 },
      { address: 'bc1q-payment', index: 2, isMutable: false, toSign: true, txid: FAILED, value: 1 },
      {
        address: 'bc1q-site',
        index: 0,
        isMutable: false,
        toSign: false,
        txid: NOT_SIGNED,
        value: 1,
      },
      // The wallet signs it, but the PSBT names no outpoint for it.
      { address: 'bc1q-payment', isMutable: false, toSign: true, txid: '', value: 1 },
      // Signed through the wsh descriptor: the signer does not mark it (position 5).
      {
        address: 'bc1q-wsh-policy',
        index: 0,
        isMutable: false,
        toSign: false,
        txid: WSH_POLICY,
        value: 1,
      },
      // On the wallet's own ordinals address, not signed by this request.
      {
        address: 'bc1p-ordinals',
        index: 3,
        isMutable: false,
        toSign: false,
        txid: OWN_UNSIGNED,
        value: 1,
      },
    ],
    psbtOutputs: [],
    shouldDefaultToAdvancedView: false,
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
    PsbtRequestDetailsHeader: none,
    PsbtRequestDetailsLayout: ({ children }: { children: unknown }) => children,
    PsbtRequestFee: none,
    PsbtRequestHeader: none,
    PsbtRequestRaw: none,
    PsbtRequestSighashWarningLabel: none,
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
vi.mock('./classify-coin', () => ({
  classifyOutpointAt: (outpoint: string) => {
    const answer = mocks.scans.get(outpoint);
    return answer ? Promise.resolve(answer) : Promise.reject(new Error('ord answered HTTP 503'));
  },
}));

const inscribed: UtxoClassification = hasAssets(assetDetails.inscription);

beforeEach(() => {
  mocks.mode = 'mainnet';
  mocks.scans = new Map<string, unknown>([
    [`${INSCRIBED}:0`, inscribed],
    [`${PLAIN}:1`, cleanScan],
    [`${WSH_POLICY}:0`, cleanScan],
    [`${OWN_UNSIGNED}:3`, cleanScan],
  ]);
});
afterEach(cleanup);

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
    expect(
      section.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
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
});
