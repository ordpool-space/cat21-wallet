// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { sendingWorker } from '@tests/unit/sending-worker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { emptyUtxos } from '@leather.io/services';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { RpcSendTransferContainer } from '@app/pages/rpc-send-transfer/rpc-send-transfer-container';

import { cleanScan, coin, paymentAddress } from './plain-send-coins.fixtures';

/**
 * A window that offers a send, on the real read of the account's coins and the real
 * service worker's answer about them.
 */

const mocks = vi.hoisted(() => ({ getAccountUtxos: vi.fn() }));

vi.mock('@leather.io/services', () => ({
  emptyUtxos: {
    confirmed: [],
    inbound: [],
    outbound: [],
    protected: [],
    dust: [],
    unspendable: [],
    available: [],
    unchecked: [],
  },
  getUtxosService: () => mocks,
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
vi.mock('./classify-coin', () => ({ classifyOutpointAt: () => Promise.resolve(cleanScan) }));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useCurrentBtcBalance: () => ({
    state: 'known',
    btc: createBtcBalance(createMoney(90_000, 'BTC')),
    unchecked: [],
  }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'mainnet', bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ id: 'mainnet', chain: { bitcoin: { mode: 'mainnet' } } }),
}));
const request = vi.hoisted(() => ({
  account: { id: { fingerprint: 'aabbccdd', accountIndex: 0 } },
}));
vi.mock('@app/services/accounts/use-account-request', () => ({ useAccountRequest: () => request }));
vi.mock('@app/services/accounts/use-native-segwit-account-request', () => ({
  useNativeSegwitAccountRequest: () => request,
}));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => undefined,
}));
vi.mock('@app/query/common/account-balance/retry-failed-btc-reads', () => ({
  readFailedBtcReads: () => Promise.resolve(),
  retryFailedBtcReads: () => Promise.resolve(),
}));
vi.mock('@app/features/cat21-confirmation/cat21-funding-notice', () => ({
  useRuneEtchingTxids: () => ({}),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));
vi.mock('@app/components/wallet-name', () => ({ WalletName: () => null }));
vi.mock('@app/pages/rpc-send-transfer/use-rpc-send-transfer', () => ({
  useRpcSendTransfer: () => ({ recipients: [] }),
}));
vi.mock('./plain-send-fees', () => ({
  usePlainSendFeeQuotes: () => ({ quotes: {}, lastQuotes: {} }),
  coversEveryOption: () => true,
}));
vi.mock('@app/components/loaders/bitcoin-utxos-loader', () => ({
  BitcoinUtxosLoader: () => <button>Approve</button>,
}));
vi.mock('@app/features/fee-editor/bitcoin/bitcoin-fee-editor.provider', () => ({
  BitcoinFeeEditorProvider: () => null,
}));

const post = vi.fn(() => Promise.resolve(new Response('ab'.repeat(32))));

function openWindow(
  change?: (session: Map<string, unknown>) => void,
  worker = sendingWorker(post)
) {
  change?.(worker.session);
  vi.stubGlobal('chrome', { runtime: { connect: worker.connect } });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RadixTooltip.Provider>
        <MemoryRouter>
          <RpcSendTransferContainer />
        </MemoryRouter>
      </RadixTooltip.Provider>
    </QueryClientProvider>
  );
  return worker;
}

beforeEach(() => {
  mocks.getAccountUtxos.mockResolvedValue({
    ...emptyUtxos,
    available: [coin('1', paymentAddress, 90_000)],
  });
});
afterEach(() => {
  cleanup();
  post.mockClear();
  vi.unstubAllGlobals();
});

describe('a site asks for a send', () => {
  it('can be approved once the service worker has told which coins are held', async () => {
    openWindow();
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('cannot while the service worker cannot tell, and the window says why', async () => {
    openWindow(session => session.set('cat21:spent-coins', 'damaged'));
    const reason = await screen.findByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownReason);
    expect(reason.textContent).toBe(
      'Reason: The wallet could not check which coins are already spent. Try again in a moment. If this message stays, close the browser completely and open it again.'
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('can be approved again once the browser was closed, which ends its session storage', async () => {
    const worker = openWindow(session => session.set('cat21:spent-coins', 'damaged'));
    await screen.findByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownReason);
    cleanup();
    openWindow(session => session.clear(), worker);
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
  });
});
