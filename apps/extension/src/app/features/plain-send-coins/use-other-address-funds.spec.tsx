// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import BigNumber from 'bignumber.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';

import { logger } from '@shared/logger';

import { useOtherAddressFunds } from './use-other-address-funds';

const PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const ELSEWHERE = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';

const mocks = vi.hoisted(() => ({
  scan: vi.fn<(outpoint: string) => Promise<'clean'>>(),
  feeRates: vi.fn(() => Promise.resolve({ standard: { rate: 1 } })),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'mainnet' } } }),
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({}));
vi.mock('./classify-coin', () => ({
  classifyOutpointAt: (outpoint: string) => mocks.scan(outpoint),
}));
vi.mock('@leather.io/services', () => ({
  getOrdpoolFeeRatesClient: () => ({ fetchBitcoinFeeRates: mocks.feeRates }),
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
// The package does not load in jsdom: no coin is too small here, and no fee.
vi.mock('@leather.io/bitcoin', () => ({
  filterUneconomicalUtxos: ({ utxos }: { utxos: OwnedUtxo[] }) => utxos,
  getSpendableAmount: ({ utxos }: { utxos: OwnedUtxo[] }) => ({
    spendableAmount: new BigNumber(utxos.reduce((sum, coin) => sum + coin.value, 0)),
    fee: 0,
  }),
}));

const COINS = Array.from({ length: 10 }, (_, i) => ({
  txid: `b${i}`.repeat(32),
  vout: 0,
  value: 10_000,
  address: ELSEWHERE,
  path: '',
  keyOrigin: '',
}));

function openLine(coins: OwnedUtxo[], enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return renderHook(
    (props: { coins: OwnedUtxo[]; enabled: boolean }) =>
      useOtherAddressFunds({ ...props, paymentAddress: PAYMENT }),
    { wrapper, initialProps: { coins, enabled } }
  );
}

function pass(ms: number) {
  return act(() => vi.advanceTimersByTimeAsync(ms));
}

describe("the dialog's line on sats at other addresses", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    mocks.scan.mockReset();
    mocks.feeRates.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('scans at most 4 coins at once and every coin', async () => {
    let running = 0;
    let most = 0;
    mocks.scan.mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise(resolve => setTimeout(resolve, 100));
      running -= 1;
      return 'clean';
    });
    const line = openLine(COINS);
    await pass(1_000);
    expect(line.result.current).toMatchObject({ sats: 100_000, paymentAddress: PAYMENT });
    expect(mocks.scan).toHaveBeenCalledTimes(10);
    expect(most).toBe(4);
  });

  it('says nothing and starts no scan once the 10 seconds are over', async () => {
    mocks.scan.mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve('clean'), 6_000))
    );
    const line = openLine(COINS);
    await pass(60_000);
    // 4 at the start, 4 after 6 s; the last 2 would have started after 12 s.
    expect(mocks.scan).toHaveBeenCalledTimes(8);
    expect(line.result.current).toBeNull();
  });

  it('asks nothing while not enabled, and shows no earlier answer then', async () => {
    mocks.scan.mockResolvedValue('clean');
    const line = openLine(COINS, false);
    await pass(100);
    expect(mocks.scan).not.toHaveBeenCalled();
    expect(mocks.feeRates).not.toHaveBeenCalled();
    line.rerender({ coins: COINS, enabled: true });
    await pass(100);
    expect(line.result.current).toMatchObject({ sats: 100_000 });
    line.rerender({ coins: COINS, enabled: false });
    expect(line.result.current).toBeNull();
  });

  it('reads anew for another coin set, and scans only the coin new to it', async () => {
    mocks.scan.mockResolvedValue('clean');
    const line = openLine(COINS.slice(0, 2));
    await pass(100);
    expect(line.result.current).toMatchObject({ sats: 20_000 });
    line.rerender({ coins: COINS.slice(0, 3), enabled: true });
    expect(line.result.current).toBeNull();
    await pass(100);
    expect(line.result.current).toMatchObject({ sats: 30_000 });
    expect(mocks.scan).toHaveBeenCalledTimes(3);
  });
});
