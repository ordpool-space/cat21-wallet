import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { createBitcoinFeeRatesQueryConfig } from './bitcoin-fee-rates.query-config';

const fetchBitcoinFeeRates = vi.hoisted(() => vi.fn());
vi.mock('@leather.io/services', () => ({
  getOrdpoolFeeRatesClient: () => ({ fetchBitcoinFeeRates }),
}));

it('asks the API itself: the age of the query is the age of the answer', async () => {
  const rates = { low: { rate: 1 }, standard: { rate: 2 }, high: { rate: 3 } };
  fetchBitcoinFeeRates.mockResolvedValue(rates);
  const { queryKey, queryFn } = createBitcoinFeeRatesQueryConfig({
    network: defaultNetworksKeyedById.mainnet,
    quoteCurrency: 'USD',
    assetVisibility: {},
  });
  expect(await new QueryClient().fetchQuery({ queryKey, queryFn })).toEqual(rates);
  expect(fetchBitcoinFeeRates).toHaveBeenCalledWith({
    signal: expect.any(AbortSignal),
    skipCache: true,
  });
});
