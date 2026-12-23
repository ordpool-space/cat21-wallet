// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter, Route, Routes } from 'react-router';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createBitcoinFeeRatesQueryKey } from '@leather.io/queries';
import { createMoney } from '@leather.io/utils';

import { useFeeEditorContext } from '@app/features/fee-editor/fee-editor.context';

import { RpcSendTransferContainer } from './rpc-send-transfer-container';

/**
 * The fee choice of a site's send request, from the network's answer to the
 * window. The real rate query, pricing and fee editor run over a mocked
 * fee-rate client; the coins, the balance and the request are mocked.
 */
const mocks = vi.hoisted(() => ({
  fetchBitcoinFeeRates: vi.fn(),
  settings: { network: { id: 'mainnet' } },
  coins: { spendable: new Array<unknown>(), status: 'ready' },
}));
vi.mock('@leather.io/services', () => ({
  getOrdpoolFeeRatesClient: () => ({ fetchBitcoinFeeRates: mocks.fetchBitcoinFeeRates }),
}));
vi.mock('@app/hooks/use-user-settings', () => ({ useUserSettings: () => mocks.settings }));
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => mocks.coins,
}));
vi.mock('@app/features/plain-send-coins/plain-send-coins-notice', () => ({
  PlainSendHeld: () => <p>Checking the coins</p>,
  PlainSendCoinsNotice: () => null,
}));
vi.mock('@app/components/loading-spinner', () => ({ LoadingSpinner: () => <p>Loading</p> }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => null,
}));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useCurrentBtcBalance: () => ({ state: 'known', btc: {} }),
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ coinState: { state: 'known' } }),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({ useAccountRequest: () => ({}) }));
vi.mock('./use-rpc-send-transfer', () => ({ useRpcSendTransfer: () => request }));

const address = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const request = { recipients: [{ address, amount: createMoney(20_000, 'BTC') }] };
const START = new Date('2026-12-22T12:00:00Z').getTime();
const MINUTE = 60_000;

function rates(standard: number) {
  return {
    low: { rate: standard / 2 },
    standard: { rate: standard },
    high: { rate: standard * 2 },
  };
}
function coin(tag: string) {
  return { txid: tag.repeat(32), vout: 0, value: 500_000, address };
}

/** The window's page: the rate that is chosen, and the option "Low" to choose. */
function Chosen() {
  const { fees, selectedFee, onSetSelectedFee } = useFeeEditorContext();
  return <button onClick={() => onSetSelectedFee(fees.slow)}>Rate {selectedFee.feeRate}</button>;
}

function openWindow(stored?: { rate: number; answeredAt: number }) {
  const client = new QueryClient();
  if (stored) {
    type Settings = Parameters<typeof createBitcoinFeeRatesQueryKey>[0];
    const key = createBitcoinFeeRatesQueryKey(mocks.settings as Settings);
    client.setQueryData(key, rates(stored.rate), { updatedAt: stored.answeredAt });
  }
  function page() {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Routes>
            <Route element={<RpcSendTransferContainer />}>
              <Route path="/" element={<Chosen />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }
  const { container, rerender } = render(page());
  return { text: () => container.textContent, again: () => rerender(page()) };
}
function pass(ms: number) {
  return act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  mocks.coins = { spendable: [coin('a1')], status: 'ready' };
  mocks.fetchBitcoinFeeRates.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('opens with the next answer when the stored fee rates are older than ten minutes', async () => {
  const held = Promise.withResolvers<ReturnType<typeof rates>>();
  mocks.fetchBitcoinFeeRates.mockReturnValue(held.promise);
  const { text } = openWindow({ rate: 2, answeredAt: START - 10 * MINUTE - 1 });
  await pass(5_000);
  expect(text()).toBe('CAT-21 walletLoading');
  held.resolve(rates(20));
  await pass(10);
  expect(text()).toBe('Rate 20');
});

it('opens at once with stored fee rates of the last ten minutes', async () => {
  mocks.fetchBitcoinFeeRates.mockReturnValue(new Promise(() => undefined));
  const { text } = openWindow({ rate: 2, answeredAt: START - 10 * MINUTE + 1_000 });
  await pass(10);
  expect(text()).toBe('Rate 2');
});

it('keeps the choice while the coins are checked again', async () => {
  mocks.fetchBitcoinFeeRates.mockResolvedValue(rates(2));
  const { text, again } = openWindow();
  await pass(10);
  act(() => screen.getByRole('button').click());
  expect(text()).toBe('Rate 1');

  mocks.coins = { ...mocks.coins, status: 'checking' };
  again();
  expect(text()).toBe('CAT-21 walletChecking the coins');
  mocks.coins = { spendable: [coin('a1'), coin('b2')], status: 'ready' };
  again();
  expect(text()).toBe('Rate 1');
});
