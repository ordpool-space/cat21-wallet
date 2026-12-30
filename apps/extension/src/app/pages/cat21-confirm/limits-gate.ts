import {
  type AccountLimits,
  type AgentLimits,
  isAgentModeOn,
  limitsOf,
} from '@shared/cat21/agent-limits';
import { LIMITS_UNREADABLE, readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';

import { detectIntentKind, makeAgentPolicyDeps } from '@background/cat21/agent-policy-deps';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';

interface LimitsGateArgs {
  accountId: string;
  /** The limits this window read last. */
  shown(): AccountLimits;
  /** Asks the service worker for the limits as they are stored now. */
  ask(): Promise<AgentLimits>;
  spentToday(): number;
  getOwnAddresses(): string[];
}

type EvaluatedAction = Parameters<Cat21RpcDeps['evaluateAgentPolicy']>;

/**
 * The limits check of a window that asks a person. The answer to a click comes from the
 * limits the window shows; `assertStillAllowed` puts the same action to the stored ones,
 * right before it is signed or published. The booking checks only what is spent, so an
 * ask and accepting a bid have their price, address and allowed action checked here.
 */
export function createLimitsGate({
  accountId,
  shown,
  ask,
  spentToday,
  getOwnAddresses,
}: LimitsGateArgs) {
  const byShown = makeAgentPolicyDeps({ limits: shown, spentToday, getOwnAddresses });
  let evaluated: EvaluatedAction | null = null;

  async function readStored(): Promise<AccountLimits> {
    try {
      return limitsOf(await ask(), accountId);
    } catch {
      // Without an answer the limits are unknown, and nothing is signed.
      return 'unreadable';
    }
  }

  return {
    agentMode: byShown.agentMode,

    evaluateAgentPolicy(...action: EvaluatedAction) {
      evaluated = action;
      return byShown.evaluateAgentPolicy(...action);
    },

    async assertStillAllowed(): Promise<void> {
      const action = evaluated;
      if (action === null) throw new Error('limits-not-checked');
      const now = await readStored();
      const [intent] = action;
      const decision = makeAgentPolicyDeps({
        limits: () => now,
        spentToday,
        getOwnAddresses,
      }).evaluateAgentPolicy(...action);
      if (!decision.allowed) {
        const detail = decision.detail ? `: ${decision.detail}` : '';
        throw new Error(`limits-refused: ${decision.reason}${detail}`);
      }
      if (now === 'none') return;
      const policy = readStoredAgentPolicy(now);
      if (policy === null) throw new Error(LIMITS_UNREADABLE);
      const kind = detectIntentKind(intent);
      // Without any action ticked, the list does not limit what a person does.
      if (policy.allowedOperations.length > 0 && !policy.allowedOperations.includes(kind)) {
        throw new Error(`operation-kind-not-allowed: ${kind}`);
      }
      if (intent.mode === 'autonomous' && !isAgentModeOn(now)) throw new Error('agent-disabled');
    },
  };
}
