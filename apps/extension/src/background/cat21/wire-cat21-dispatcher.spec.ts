import type { AgentPolicy } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import type { AccountLimits } from '@shared/cat21/agent-limits';
import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';

import { wireCat21Dispatcher } from './wire-cat21-dispatcher';

function policy(overrides: Partial<AgentPolicy> = {}): AgentPolicy {
  return {
    enabled: true,
    maxSpendPerActionSats: 10_000,
    dailyCapSats: 100_000,
    maxFeeRateSatPerVbyte: 50,
    floorPriceSatsPerCat: 21_000,
    allowedCounterparties: [],
    allowedOperations: [...AGENT_OPERATION_KINDS],
    ...overrides,
  };
}

/**
 * The minimum-viable shape that satisfies enforceMintInvariants for an
 * autonomous mint test. The exact field set lives in
 * `Cat21MintIntent` (apps/extension/src/background/cat21/types.ts) but
 * we keep this helper in-spec to avoid coupling to the implementation
 * file location during the dispatcher refactor.
 */
function autonomousMintMessage(feeRate = 5) {
  return {
    type: 'cat21_mint' as const,
    requestId: 'req-test',
    intent: {
      recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      feeRate,
      mode: 'autonomous' as const,
    },
  };
}

describe('wireCat21Dispatcher', () => {
  it('denies an autonomous call with agent-disabled when the account has no policy', async () => {
    const limits: AccountLimits = 'none';
    const dispatcher = wireCat21Dispatcher({
      limits: () => limits,
      spentToday: () => 0,
      getOwnAddresses: () => [],
    });

    const reply = await dispatcher.handle(autonomousMintMessage(), 'mcp-nmh');
    expect(reply.result.ok).toBe(false);
    if (!reply.result.ok) {
      expect(reply.result.value.reason).toBe('agent-disabled');
    }
  });

  it('allows the autonomous path past the policy gate when the policy permits the action', async () => {
    // Policy that allows a 5 sat/vB mint (under the 50 sat/vB ceiling).
    // The dispatcher will pass the gate and then fall through to the
    // wiring-pending sign/broadcast stubs, surfacing a typed denial
    // there. We only assert that the gate was NOT the denial source.
    const limits = policy({
      enabled: true,
      maxSpendPerActionSats: 100_000,
      dailyCapSats: 1_000_000,
      maxFeeRateSatPerVbyte: 50,
    });
    const dispatcher = wireCat21Dispatcher({
      limits: () => limits,
      spentToday: () => 0,
      getOwnAddresses: () => [],
    });

    const reply = await dispatcher.handle(autonomousMintMessage(5), 'mcp-nmh');
    expect(reply.result.ok).toBe(false);
    if (!reply.result.ok) {
      // Not the policy gate: must be a downstream wiring-pending failure.
      expect(reply.result.value.reason).not.toBe('agent-disabled');
      expect(reply.result.value.reason).not.toBe('policy-denied');
    }
  });

  it('denies via policy-denied when fee-rate exceeds the policy ceiling', async () => {
    // Policy allows mint, but caps fee-rate at 4 sat/vB. The test
    // calls with feeRate=10 → policy denies with 'fee-rate-above-ceiling'
    // which the dispatcher folds into rpc-reason 'policy-denied'.
    const limits = policy({
      enabled: true,
      maxFeeRateSatPerVbyte: 4,
    });
    const dispatcher = wireCat21Dispatcher({
      limits: () => limits,
      spentToday: () => 0,
      getOwnAddresses: () => [],
    });

    const reply = await dispatcher.handle(autonomousMintMessage(10), 'mcp-nmh');
    expect(reply.result.ok).toBe(false);
    if (!reply.result.ok) {
      expect(reply.result.value.reason).toBe('policy-denied');
      expect(reply.result.value.detail).toMatch(/fee-rate-above-ceiling/);
    }
  });

  it("constructs with the ledger's day total", () => {
    const limits: AccountLimits = 'none';
    const dispatcher = wireCat21Dispatcher({
      limits: () => limits,
      spentToday: () => 0,
      getOwnAddresses: () => [],
    });
    expect(dispatcher).toBeDefined();
  });
});
