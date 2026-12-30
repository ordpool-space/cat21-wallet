import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { calculateMaxSpend } from '@leather.io/bitcoin';
import { defaultCurrentNetwork } from '@leather.io/models';
import {
  HttpCacheService,
  type SettingsService,
  UtxosService,
  emptyUtxos,
  getBitcoinCoinSelectionService,
  getBitcoinTransactionFeesService,
  initServicesContainer,
} from '@leather.io/services';

import { DUMMY_P2TR_RECIPIENT } from '../swap.constants';
import { createAccountSwapAsset, defaultBtcAsset } from './test-utils/fixtures';
import { renderUseSwapState } from './test-utils/render';
import {
  createStubMarketDataService,
  createStubStacksTransactionFeesService,
  createStubSwapService,
} from './test-utils/services.stub';

/**
 * The spendable bitcoin of a swap over the services themselves, coin selection
 * included. Only the account's coins and the answer of the fee endpoint are given.
 */

class NoCache extends HttpCacheService {
  fetchWithCacheInternal<T>(_key: unknown[], fetchFn: () => Promise<T>): Promise<T> {
    return fetchFn();
  }
  clearInternal(): Promise<void> {
    return Promise.resolve();
  }
}

class MainnetSettings implements SettingsService {
  getSettings() {
    return { network: defaultCurrentNetwork, quoteCurrency: 'USD' as const, assetVisibility: {} };
  }
}

const coins = [60_000, 40_000].map((value, vout) => ({
  txid: 'a1'.repeat(32),
  vout,
  value,
  address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  path: `m/84'/0'/0'/0/${vout}`,
  keyOrigin: `test/84'/0'/0'/0/${vout}`,
}));

const btcAsset = createAccountSwapAsset({
  asset: defaultBtcAsset,
  balance: { crypto: 100_000, quote: 50_00 },
});

function givenCoins(available: typeof coins) {
  vi.spyOn(UtxosService.prototype, 'getAccountUtxos').mockResolvedValue({
    ...emptyUtxos,
    available,
  });
}

function renderSwap() {
  return renderUseSwapState({
    baseSwapAssets: [btcAsset],
    dependencies: {
      services: {
        swapService: createStubSwapService({ baseSwapAssets: [btcAsset] }),
        marketDataService: createStubMarketDataService({}),
        stacksTransactionFeesService: createStubStacksTransactionFeesService(),
        bitcoinTransactionFeesService: getBitcoinTransactionFeesService(),
        bitcoinCoinSelectionService: getBitcoinCoinSelectionService(),
      },
    },
  });
}

describe('the spendable bitcoin of a swap', () => {
  beforeAll(() => {
    initServicesContainer({
      env: { environment: 'test' },
      settingsService: MainnetSettings,
      cacheService: NoCache,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('is everything the coins leave at the rate of the chosen tier', async () => {
    givenCoins(coins);
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ fastestFee: 30, halfHourFee: 20, hourFee: 10 }))
    );
    const max = calculateMaxSpend({ recipient: DUMMY_P2TR_RECIPIENT, utxos: coins, feeRate: 20 });
    expect(max.spendAllFee).toBeGreaterThan(0);

    const result = renderSwap();
    act(() => result.current.actions.setBaseSwapAsset(btcAsset));
    await waitFor(() => expect(result.current.state.isInputReady).toBe(true));
    act(() => result.current.actions.setBaseAmountByPercentage(1));
    expect(result.current.state.baseAmount).toBe(max.spendableBitcoin.toString());
  });

  it('is zero for an account without coins', async () => {
    givenCoins([]);
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ fastestFee: 30, halfHourFee: 20, hourFee: 10 }))
    );
    const result = renderSwap();
    act(() => result.current.actions.setBaseSwapAsset(btcAsset));
    await waitFor(() => expect(result.current.state.isInputReady).toBe(true));
    act(() => result.current.actions.setBaseAmountByPercentage(1));
    expect(result.current.state.baseAmount).toBe('0');
  });
});
