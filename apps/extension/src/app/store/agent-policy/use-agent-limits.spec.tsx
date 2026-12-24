// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createLimitsWorker } from '@tests/unit/limits-worker';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { expect, it, vi } from 'vitest';

import { useAgentLimits } from './use-agent-limits';

const KEY = 'a1b2c3d4:0';
const LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
const OFF = { ...LIMITS, enabled: false };

const worker = createLimitsWorker();
vi.stubGlobal('chrome', { storage: worker.storage, runtime: { connect: worker.connect } });

function Client({ children }: PropsWithChildren) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

it('an open page learns that agent mode was turned off, and on again', async () => {
  worker.storeLimits({ [KEY]: LIMITS });
  const { result } = renderHook(() => useAgentLimits(KEY).shown, { wrapper: Client });
  await waitFor(() => expect(result.current).toMatchObject({ limits: LIMITS }));

  await worker.limits.turnOff(KEY);
  await waitFor(() => expect(result.current).toMatchObject({ limits: OFF }));

  expect(await worker.limits.save(KEY, LIMITS, OFF)).toEqual({ outcome: 'stored' });
  await waitFor(() => expect(result.current).toMatchObject({ limits: LIMITS }));
});
