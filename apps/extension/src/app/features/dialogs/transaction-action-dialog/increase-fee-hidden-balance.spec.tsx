// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import {
  WalletSettings,
  amountsOnPage,
  letTooltipsOpen,
  settingsWith,
} from '@tests/unit/hidden-amounts';
import { openWindow } from '@tests/unit/scrolled-window';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

import { quoteReplacementFee } from './hooks/cat21-rbf-fee';
import { IncreaseBtcFeeSheet } from './increase-btc-fee-dialog';

/* "Increase fee" with the real setting and the real rules for a fee. The transaction, the
   balance and the coins are given in the shape their hooks return. */

const reads = vi.hoisted(() => ({ balance: {}, changeSats: 0 }));

vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useCurrentBtcBalance: () => reads.balance,
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ coinState: { state: 'known' } }),
  useCurrentNativeSegwitUtxos: () => ({ coinState: { state: 'known' } }),
}));
vi.mock('@app/common/hooks/use-location-state', () => ({
  useLocationStateWithCache: () => 'aa'.repeat(32),
}));
vi.mock('./hooks/use-btc-increase-fee', () => ({
  useBtcIncreaseFee: () => ({
    isBroadcasting: false,
    onSubmit: vi.fn(),
    minimumFeeRate: 2,
    original: {
      locktime: 0,
      outputs: [
        { address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', valueSats: 31_000 },
        { address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', valueSats: reads.changeSats },
      ],
    },
    originalFeeSats: 200,
    isReadFromServer: false,
    descendants: { status: 'known', descendants: [], feeSats: 0 },
    bumpCheck: { status: 'allowed', inputs: [] },
    quoteFee: (feeRate: string) =>
      quoteReplacementFee(feeRate, {
        originalFeeSats: 200,
        descendantFeeSats: 0,
        originalVsize: 200,
        replacementVsize: 200,
        highestRecommendedRate: null,
        maxFeeMultiplier: 50,
        change: { valueSats: reads.changeSats, dustFloorSats: 294 },
      }),
    heldBack: null,
  }),
}));
// 50 000 dollars a bitcoin.
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => ({ price: createMoney(50_000_00, 'USD') }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ name: 'Mainnet', chain: { bitcoin: { mode: 'mainnet' } } }),
}));
vi.mock('@app/common/use-wallet-type', () => ({
  useWalletType: () => ({ whenWallet: ({ software }: { software: unknown }) => software }),
}));
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry: vi.fn() }),
}));

function knownBalance(unchecked = new Array<{ cause: string }>()) {
  return { state: 'known', btc: createBtcBalance(createMoney(5_100_000, 'BTC')), unchecked };
}
const balance = ['0.051', '5100000', '2550'];

function openDialog({ isHidden }: { isHidden: boolean }) {
  render(
    <WalletSettings store={settingsWith({ isHidden })}>
      <MemoryRouter initialEntries={[RouteUrls.IncreaseBtcFee]}>
        <IncreaseBtcFeeSheet />
      </MemoryRouter>
    </WalletSettings>
  );
}

beforeEach(() => {
  openWindow();
  letTooltipsOpen();
  reads.balance = knownBalance();
  reads.changeSats = 47_000;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('"Increase fee" with hidden amounts', () => {
  it('names the balance nowhere', () => {
    openDialog({ isHidden: true });
    expect(screen.getByText('Balance:').textContent).toBe('Balance: ***');
    expect(amountsOnPage(balance)).toEqual([]);
  });

  it('names the balance while amounts are shown', () => {
    openDialog({ isHidden: false });
    expect(screen.getByText('Balance:').textContent).toBe(
      'Balance: 0.05100000\u00a0BTC ($2,550.00)'
    );
    expect(amountsOnPage(balance)).toEqual(['0.051', '2550']);
  });

  it('keeps what the transaction pays and the fee', () => {
    openDialog({ isHidden: true });
    expect(amountsOnPage(['31000'])).toEqual(['31000']);
    expect(screen.getByTestId('increase-fee-new-fee').textContent).toBe(
      'New fee: 400\u00a0sats ($0.20) (before: 200\u00a0sats ($0.10))'
    );
  });

  it('says that the funds do not cover a higher fee, without the balance', () => {
    reads.changeSats = 300;
    openDialog({ isHidden: true });
    expect(screen.getByTestId('increase-fee-error').textContent).toBe(
      'Insufficient funds. The change of this transaction does not cover a higher fee.'
    );
    expect(amountsOnPage(balance)).toEqual([]);
  });

  it('keeps "Balance unknown" for a balance that could not be read', () => {
    reads.balance = {
      state: 'unknown',
      errorMessage: 'HTTP 503',
      isRetrying: false,
      retry: vi.fn(),
    };
    openDialog({ isHidden: true });
    expect(screen.getByText('Balance unknown')).toBeTruthy();
  });

  it('keeps "Unknown", with why, for a coin that could not be checked', () => {
    reads.balance = knownBalance([{ cause: 'cat21-ord answered HTTP 503' }]);
    openDialog({ isHidden: true });
    expect(screen.getByTestId('increase-fee-balance-unchecked-unknown').textContent).toBe(
      'Balance: Unknown'
    );
    expect(screen.getByTestId('increase-fee-balance-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(amountsOnPage(balance)).toEqual([]);
  });
});
