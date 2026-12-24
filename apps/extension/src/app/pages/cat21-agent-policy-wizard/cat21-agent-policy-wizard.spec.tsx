// @vitest-environment jsdom
/* The limits page belongs to one account, over the real slices: its fields hold
   the active account's limits, and storing takes only those. */
import { Provider } from 'react-redux';

import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { field, renderCatForm, type, wentOnTo } from '@tests/unit/cat-form-page';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useCurrentAccountId } from '@app/store/accounts/account';
import { activeSlice, userSwitchesAccount } from '@app/store/active/active.slice';
import {
  accountIdToSliceKey,
  useStoreAgentPolicyFor,
} from '@app/store/agent-policy/agent-policy.hooks';
import { agentPolicySlice, setPolicyForAccount } from '@app/store/agent-policy/agent-policy.slice';
import {
  agentModeTurnedOffSlice,
  limitsNotStoredSlice,
} from '@app/store/agent-policy/limits-not-stored.slice';
import { uiSlice } from '@app/store/ui/ui.slice';

import { Cat21AgentPolicyWizard } from './cat21-agent-policy-wizard';

vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useCurrentAccountDisplayName: () => ({
    data: `Account ${useCurrentAccountId().accountIndex + 1}`,
  }),
}));
// Whether the limits are on the disk: cat21-agent-policy-wizard.stored.spec.tsx.
vi.mock('@app/store/agent-policy/confirm-limits', () => ({
  beginTurn: () => 1,
  confirmLimits: () => Promise.resolve('stored'),
}));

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
      agentPolicy: agentPolicySlice.reducer,
      limitsNotStored: limitsNotStoredSlice.reducer,
      agentModeTurnedOff: agentModeTurnedOffSlice.reducer,
      ui: uiSlice.reducer,
    }),
  });
  store.dispatch(userSwitchesAccount(first));
  return store;
}

let store: ReturnType<typeof newStore>;

function policyOf(account: typeof first): AgentPolicy | undefined {
  return store.getState().agentPolicy.policies[accountIdToSliceKey(account)];
}
function give(account: typeof first, policy: AgentPolicy) {
  store.dispatch(setPolicyForAccount({ accountId: accountIdToSliceKey(account), policy }));
}
function open() {
  renderCatForm(
    <Provider store={store}>
      <Cat21AgentPolicyWizard />
    </Provider>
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
});
afterEach(cleanup);

describe('the limits page belongs to one account', () => {
  it('names the account its limits belong to', () => {
    open();
    expect(screen.getByTestId('cat21-agent-policy-account').textContent).toBe(
      'Limits of Account 1'
    );
    act(() => void store.dispatch(userSwitchesAccount(second)));
    expect(screen.getByTestId('cat21-agent-policy-account').textContent).toBe(
      'Limits of Account 2'
    );
  });

  it.each([
    ['another account', second],
    ['another wallet', otherWallet],
  ])('%s starts the form anew with its own limits and addresses', async (_name, account) => {
    give(first, limits(111_111, ['bc1qfirst']));
    give(account, limits(222_222, ['bc1qsecond']));
    open();
    type('Daily cap (sat)', '999999');
    act(() => void store.dispatch(userSwitchesAccount(account)));
    expect(field('Daily cap (sat)').value).toBe('222222');
    expect(field(/^Allowed counterparties/u).value).toBe('bc1qsecond');

    type('Daily cap (sat)', '333 333');
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(policyOf(account)).toMatchObject({
      dailyCapSats: 333_333,
      allowedCounterparties: ['bc1qsecond'],
    });
    expect(policyOf(first)).toEqual(limits(111_111, ['bc1qfirst']));
  });

  it('an account without limits gets the proposed ones, not those of the account before', () => {
    give(first, limits(111_111, ['bc1qfirst']));
    open();
    act(() => void store.dispatch(userSwitchesAccount(second)));
    expect(field('Daily cap (sat)').value).toBe('100000');
    expect(field(/^Allowed counterparties/u).value).toBe('');
  });

  it('a switch between the click and storing stores nothing, and the page says so', async () => {
    give(first, limits(111_111));
    give(second, limits(222_222));
    open();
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
    expect(field('Daily cap (sat)').value).toBe('222222');
    expect(policyOf(first)).toEqual(limits(111_111));
    expect(policyOf(second)).toEqual(limits(222_222));
    expect(wentOnTo()).toBeNull();
  });
});

describe('useStoreAgentPolicyFor', () => {
  function storing() {
    return renderHook(() => useStoreAgentPolicyFor(), {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    }).result.current;
  }

  it('stores for the account the limits were edited for', () => {
    expect(storing()(accountIdToSliceKey(first), limits(5_000))).toBe(true);
    expect(policyOf(first)).toEqual(limits(5_000));
  });

  it.each([
    ['another account', second],
    ['another wallet', otherWallet],
  ])('stores nothing while %s is active', (_name, account) => {
    const storeFor = storing();
    store.dispatch(userSwitchesAccount(account));
    expect(storeFor(accountIdToSliceKey(first), limits(5_000))).toBe(false);
    expect(store.getState().agentPolicy.policies).toEqual({});
  });
});
