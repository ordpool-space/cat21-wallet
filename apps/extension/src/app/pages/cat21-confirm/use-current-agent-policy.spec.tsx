// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useCurrentAgentPolicy } from './use-current-agent-policy';

/** Which limits hold while the browser's storage changes under an open page. */

const LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 5_000,
  dailyCapSats: 10_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: [],
};
const HIGHER: AgentPolicy = { ...LIMITS, maxSpendPerActionSats: 9_000 };

const mocks = vi.hoisted(() => {
  const policies: Record<string, unknown> = {};
  return {
    accountIndex: 0,
    policies,
    listeners: new Set<(changes: object, area: string) => void>(),
  };
});

vi.mock('react-redux', () => {
  const store = {
    getState: () => ({ agentPolicy: { policies: mocks.policies } }),
    subscribe: () => () => undefined,
  };
  return { useStore: () => store, useSelector: () => undefined };
});
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'f00dbabe', accountIndex: mocks.accountIndex }),
}));

function stores(root: unknown, area = 'local') {
  act(() =>
    mocks.listeners.forEach(listener => listener({ 'persist:root': { newValue: root } }, area))
  );
}

function rootOf(policies: unknown) {
  return { agentPolicy: { policies } };
}

describe('useCurrentAgentPolicy', () => {
  beforeEach(() => {
    mocks.accountIndex = 0;
    mocks.policies = { 'f00dbabe:0': LIMITS };
    mocks.listeners.clear();
    vi.stubGlobal('chrome', {
      storage: {
        local: { get: () => Promise.resolve({}) },
        onChanged: {
          addListener: (listener: () => void) => mocks.listeners.add(listener),
          removeListener: (listener: () => void) => mocks.listeners.delete(listener),
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('takes the limits another window stored', () => {
    const { result } = renderHook(useCurrentAgentPolicy);
    expect(result.current).toEqual(LIMITS);
    stores(rootOf({ 'f00dbabe:0': HIGHER }));
    expect(result.current).toEqual(HIGHER);
  });

  it.each([
    { what: 'no policy at all', policies: {} },
    { what: 'policies of other accounts alone', policies: { 'f00dbabe:1': HIGHER } },
  ])('reads a slice with $what as limits removed', ({ policies }) => {
    const { result } = renderHook(useCurrentAgentPolicy);
    stores(rootOf(policies));
    expect(result.current).toBeUndefined();
  });

  it.each([
    { what: 'is gone', root: undefined },
    { what: 'is no object', root: 'damaged' },
    { what: 'is a list', root: [] },
    { what: 'has no slice for the limits', root: {} },
    { what: 'has a slice that is no object', root: { agentPolicy: 'damaged' } },
    { what: 'has a slice without policies', root: { agentPolicy: {} } },
    { what: 'has policies that are no object', root: rootOf('damaged') },
    { what: 'has a policy that cannot be read', root: rootOf({ 'f00dbabe:0': { enabled: 1 } }) },
  ])('keeps the last known limits when the stored state $what', ({ root }) => {
    const { result } = renderHook(useCurrentAgentPolicy);
    stores(root);
    expect(result.current).toEqual(LIMITS);
    stores(rootOf({ 'f00dbabe:0': HIGHER }));
    stores(root);
    expect(result.current).toEqual(HIGHER);
  });

  it('does not carry the stored limits of one account over to another', () => {
    mocks.policies = {};
    const { result, rerender } = renderHook(useCurrentAgentPolicy);
    stores(rootOf({ 'f00dbabe:0': HIGHER }));
    expect(result.current).toEqual(HIGHER);
    mocks.accountIndex = 1;
    rerender();
    expect(result.current).toBeUndefined();
  });

  it('hears the browser’s local storage only', () => {
    const { result } = renderHook(useCurrentAgentPolicy);
    stores(rootOf({ 'f00dbabe:0': HIGHER }), 'sync');
    expect(result.current).toEqual(LIMITS);
  });
});
