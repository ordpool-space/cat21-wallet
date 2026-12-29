// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createLimitsWorker } from '@tests/unit/limits-worker';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '@shared/logger';
import { RouteUrls } from '@shared/route-urls';

import { useAgentLimits } from '@app/store/agent-policy/use-agent-limits';

import { AgentLimitsNotice } from './agent-limits-notice';

const KEY = 'a1b2c3d4:0';
const OTHER = 'a1b2c3d4:1';
const LIMITS: AgentPolicy = {
  enabled: false,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};

const worker = createLimitsWorker();
vi.stubGlobal('chrome', { storage: worker.storage, runtime: { connect: worker.connect } });

/** What the notice goes by, drawn in the same step as the notice. */
function LimitsState() {
  return <p data-testid="limits-state">{useAgentLimits(KEY).shown.state}</p>;
}

async function show(opensLimits: boolean, state: 'read' | 'not-read' = 'read') {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Routes>
          <Route
            path="/"
            element={
              <>
                <AgentLimitsNotice accountKey={KEY} opensLimits={opensLimits} />
                <LimitsState />
              </>
            }
          />
          <Route path={RouteUrls.Cat21AgentPolicy} element={<p data-testid="limits-page" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  await waitFor(() => expect(screen.getByTestId('limits-state').textContent).toBe(state), {
    timeout: 4000,
  });
}
function notice() {
  return screen.queryByTestId('cat21-check-limits');
}

beforeEach(() => {
  worker.local.writes = [];
  worker.local.read = null;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the request to check the spending limits', () => {
  it('is there for an account that is to check them, and leads to the limits page', async () => {
    worker.storeLimits({ [KEY]: LIMITS }, [KEY]);
    await show(true);
    expect(notice()?.textContent).toContain(
      'Agent mode is off. An earlier version could lose changes to your spending limits. Please check them, then turn agent mode on again.'
    );
    fireEvent.click(screen.getByTestId('cat21-check-limits-open'));
    expect(screen.getByTestId('limits-page')).toBeTruthy();
  });

  it('is there for an account that has spent and has no limits', async () => {
    worker.storeLimits({}, [KEY]);
    await show(false);
    expect(notice()).not.toBeNull();
    expect(screen.queryByTestId('cat21-check-limits-open')).toBeNull();
  });

  it('is not there for the others', async () => {
    worker.storeLimits({ [KEY]: LIMITS, [OTHER]: LIMITS }, [OTHER]);
    await show(true);
    expect(notice()).toBeNull();
  });

  it('is not there while the limits cannot be read', async () => {
    worker.storeLimits({ [KEY]: LIMITS }, [KEY]);
    worker.local.read = () => Promise.reject(new Error('no answer'));
    await show(true, 'not-read');
    expect(notice()).toBeNull();
  });

  it('closed it goes for good; a close that is not stored leaves it standing', async () => {
    worker.storeLimits({ [KEY]: LIMITS }, [KEY, OTHER]);
    await show(true);
    const failed = vi.spyOn(logger, 'error');
    worker.local.writes.push(write => write.fail());
    fireEvent.click(screen.getByTestId('cat21-check-limits-close'));
    await waitFor(
      () =>
        expect(failed).toHaveBeenCalledWith(
          'Closing the request to check the limits',
          expect.anything()
        ),
      { timeout: 4000 }
    );
    expect(worker.local.writes).toHaveLength(0);
    expect(await worker.limits.read()).toMatchObject({ toCheck: [KEY, OTHER] });
    expect(notice()).not.toBeNull();

    fireEvent.click(screen.getByTestId('cat21-check-limits-close'));
    await waitFor(() => expect(notice()).toBeNull());
    expect(await worker.limits.read()).toMatchObject({
      accounts: { [KEY]: LIMITS },
      toCheck: [OTHER],
    });
  }, 10_000);
});
