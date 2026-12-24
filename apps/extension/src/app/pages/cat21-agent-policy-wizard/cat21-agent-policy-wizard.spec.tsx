// @vitest-environment jsdom
/* The limits page belongs to one account, over the real slices and the service worker's
   own reader and writer: its fields hold the active account's limits, and saving takes
   only those. */
import { Provider } from 'react-redux';

import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { lockManager } from '@tests/unit/browser-storage';
import { field, renderCatForm, type, wentOnTo } from '@tests/unit/cat-form-page';
import { createLimitsWorker } from '@tests/unit/limits-worker';
import { storedRoot } from '@tests/unit/stored-root';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openStoredWallet } from '@shared/storage/wallet-of-window';

import { useCurrentAccountId } from '@app/store/accounts/account';
import { activeSlice, userSwitchesAccount } from '@app/store/active/active.slice';
import {
  accountIdToSliceKey,
  useSaveAgentPolicyFor,
} from '@app/store/agent-policy/agent-policy.hooks';
import { uiSlice } from '@app/store/ui/ui.slice';

import { Cat21AgentPolicyWizard } from './cat21-agent-policy-wizard';

vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useCurrentAccountDisplayName: () => ({
    data: `Account ${useCurrentAccountId().accountIndex + 1}`,
  }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({ error: vi.fn() }) }));

const worker = createLimitsWorker();
vi.stubGlobal('chrome', { storage: worker.storage, runtime: { connect: worker.connect } });
Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
worker.local.data['persist:root'] = storedRoot({ fingerprint: 'a1b2c3d4' });
await openStoredWallet();

const first = { fingerprint: 'a1b2c3d4', accountIndex: 0 };
const second = { fingerprint: 'a1b2c3d4', accountIndex: 1 };
const otherWallet = { fingerprint: 'e5f60718', accountIndex: 0 };
const REFUSED =
  'You switched to another account, so nothing was saved. Check the limits of this account.';

function limits(dailyCapSats: number, counterparties: string[] = []): AgentPolicy {
  return {
    enabled: true,
    maxSpendPerActionSats: 1_000,
    dailyCapSats,
    maxFeeRateSatPerVbyte: 50,
    floorPriceSatsPerCat: 21_000,
    allowedCounterparties: counterparties,
    allowedOperations: ['cat21_mint'],
  };
}

function newStore() {
  const store = configureStore({
    reducer: combineReducers({
      active: activeSlice.reducer,
      ui: uiSlice.reducer,
    }),
  });
  store.dispatch(userSwitchesAccount(first));
  return store;
}

let store: ReturnType<typeof newStore>;

/** What is stored for `account`. */
function policyOf(account: typeof first) {
  return worker.limits.readFor(accountIdToSliceKey(account));
}
async function open() {
  renderCatForm(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <Cat21AgentPolicyWizard />
      </QueryClientProvider>
    </Provider>
  );
  await screen.findByTestId('cat21-agent-policy-form');
}
/** Another account becomes the active one, and its form is there. */
async function switchTo(account: typeof first) {
  act(() => void store.dispatch(userSwitchesAccount(account)));
  await screen.findByTestId('cat21-agent-policy-form');
}
/** The limits stored before the page opens, by account. */
function give(...entries: [typeof first, AgentPolicy][]) {
  worker.storeLimits(
    Object.fromEntries(entries.map(([account, policy]) => [accountIdToSliceKey(account), policy]))
  );
}
function save() {
  return act(async () => {
    fireEvent.click(screen.getByTestId('cat21-agent-policy-save'));
    await Promise.resolve();
  });
}

beforeEach(() => {
  store = newStore();
  give();
});
afterEach(cleanup);

describe('the limits page belongs to one account', () => {
  it('names the account its limits belong to', async () => {
    await open();
    expect(screen.getByTestId('cat21-agent-policy-account').textContent).toBe(
      'Limits of Account 1'
    );
    await switchTo(second);
    expect(screen.getByTestId('cat21-agent-policy-account').textContent).toBe(
      'Limits of Account 2'
    );
  });

  it.each([
    ['another account', second],
    ['another wallet', otherWallet],
  ])('%s starts the form anew with its own limits and addresses', async (_name, account) => {
    give([first, limits(111_111, ['bc1qfirst'])], [account, limits(222_222, ['bc1qsecond'])]);
    await open();
    type('Daily cap (sat)', '999999');
    await switchTo(account);
    expect(field('Daily cap (sat)').value).toBe('222222');
    expect(field(/^Allowed counterparties/u).value).toBe('bc1qsecond');

    type('Daily cap (sat)', '333 333');
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await policyOf(account)).toMatchObject({
      dailyCapSats: 333_333,
      allowedCounterparties: ['bc1qsecond'],
    });
    expect(await policyOf(first)).toEqual(limits(111_111, ['bc1qfirst']));
  });

  it('an account without limits gets the proposed ones, not those of the account before', async () => {
    give([first, limits(111_111, ['bc1qfirst'])]);
    await open();
    await switchTo(second);
    expect(field('Daily cap (sat)').value).toBe('100000');
    expect(field(/^Allowed counterparties/u).value).toBe('');
  });

  it('a switch between the click and storing stores nothing, and the page says so', async () => {
    give([first, limits(111_111)], [second, limits(222_222)]);
    await open();
    type('Daily cap (sat)', '999999');
    await act(async () => {
      fireEvent.click(screen.getByTestId('cat21-agent-policy-save'));
      // Formik submits a tick after the click; the switch comes from another window in between.
      store.dispatch(userSwitchesAccount(second));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId('cat21-agent-policy-refused').textContent).toBe(REFUSED)
    );
    await screen.findByTestId('cat21-agent-policy-form');
    expect(field('Daily cap (sat)').value).toBe('222222');
    expect(await policyOf(first)).toEqual(limits(111_111));
    expect(await policyOf(second)).toEqual(limits(222_222));
    expect(wentOnTo()).toBeNull();
  });
});

describe('useSaveAgentPolicyFor', () => {
  function saving() {
    return renderHook(() => useSaveAgentPolicyFor(), {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    }).result.current;
  }

  it('stores for the account the limits were edited for', async () => {
    const saved = await saving()(accountIdToSliceKey(first), limits(5_000), 'none');
    expect(saved).toEqual({ outcome: 'stored' });
    expect(await policyOf(first)).toEqual(limits(5_000));
  });

  it.each([
    ['another account', second],
    ['another wallet', otherWallet],
  ])('stores nothing while %s is active', async (_name, account) => {
    const saveFor = saving();
    store.dispatch(userSwitchesAccount(account));
    const saved = await saveFor(accountIdToSliceKey(first), limits(5_000), 'none');
    expect(saved).toBe('another-account');
    expect((await worker.limits.read()).accounts).toEqual({});
  });
});
