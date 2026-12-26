/**
 * One account's stored spending limits (`background/cat21/agent-limits.ts`),
 * read the same way by the popup and the service worker.
 *
 * Which actions are allowed is an explicit list, so an action the wallet gains
 * later is not allowed until the person ticks it. The SDK's gate reads an
 * empty or missing list as "every action"; this reader never hands it one for
 * an agent: without an allowed action, agent mode reads as off.
 */
import type { AgentActionKind, AgentPolicy } from 'ordpool-sdk/core';

/** Every action that can be allowed, in the order the limits page lists them. */
export const AGENT_OPERATION_KINDS: readonly AgentActionKind[] = [
  'cat21_mint',
  'cat21_transfer',
  'cat21_create_ask',
  'cat21_accept_bid',
  'cat21_place_bid',
];

/** The denial code of an entry that is there but cannot be read. */
export const LIMITS_UNREADABLE = 'policy-unreadable';

/** What a refusal by the allowed actions says, to the person and to an agent. */
export const ACTION_NOT_ALLOWED_SENTENCE =
  'This action is not allowed in your spending limits for this account. You can allow it there.';

/** What a refusal by an unreadable entry says, to the person and to an agent. */
export const LIMITS_UNREADABLE_SENTENCE =
  'Your spending limits could not be read, so nothing was signed. Open the limit settings and save them again.';

/** What a page says while it reads the limits, with an end to the wait. */
export const CHECKING_LIMITS = 'Checking your spending limits…';

/** What a page says when the limits could not be read, beside a button to try again. */
export const LIMITS_NOT_READ = 'Your spending limits could not be read. Try again.';

/** Below a message about limits that stays, while another account is shown. Limits have no network. */
export const LIMITS_OF_ANOTHER_ACCOUNT =
  'The wallet may be on another account now. Go back to the one these limits are for.';

/** The sentence of a refusal the limits page can lift, or null for any other refusal. */
export function limitsRefusalSentence(detail: string): string | null {
  if (detail.includes(LIMITS_UNREADABLE)) return LIMITS_UNREADABLE_SENTENCE;
  if (detail.includes('operation-kind-not-allowed')) return ACTION_NOT_ALLOWED_SENTENCE;
  return null;
}

/** A denial's detail with its sentence behind the code, so an agent reads what a person reads. */
export function withLimitsSentence(detail: string): string {
  const sentence = limitsRefusalSentence(detail);
  return sentence === null ? detail : `${detail}. ${sentence}`;
}

/** The limits as they count, with the allowed actions written out. */
type ReadAgentPolicy = AgentPolicy & { allowedOperations: AgentActionKind[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSats(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

/**
 * Strict: an entry is read only when every field has the type and range the
 * SDK's `AgentPolicy` names (sat amounts as non-negative safe integers, the
 * fee rate as a finite non-negative number, the lists as lists). Anything else
 * answers null, a damaged entry, which signs nothing in either mode. The
 * answer carries the known fields only.
 *
 * A name in the allowed actions the wallet does not know allows nothing and is
 * left out; the known ones count. A missing list is an empty one. With no
 * allowed action agent mode is off, whatever `enabled` says; the caps still
 * bind what the person does.
 */
export function readStoredAgentPolicy(stored: unknown): ReadAgentPolicy | null {
  if (!isRecord(stored)) return null;
  const {
    enabled,
    maxSpendPerActionSats,
    dailyCapSats,
    maxFeeRateSatPerVbyte,
    floorPriceSatsPerCat,
    allowedCounterparties,
    allowedOperations: storedOperations = [],
  } = stored;
  if (
    typeof enabled !== 'boolean' ||
    !isSats(maxSpendPerActionSats) ||
    !isSats(dailyCapSats) ||
    typeof maxFeeRateSatPerVbyte !== 'number' ||
    !Number.isFinite(maxFeeRateSatPerVbyte) ||
    maxFeeRateSatPerVbyte < 0 ||
    !isSats(floorPriceSatsPerCat) ||
    !isStringList(allowedCounterparties) ||
    !Array.isArray(storedOperations)
  ) {
    return null;
  }
  const names: unknown[] = storedOperations;
  const allowedOperations = AGENT_OPERATION_KINDS.filter(kind => names.includes(kind));
  return {
    enabled: enabled && allowedOperations.length > 0,
    maxSpendPerActionSats,
    dailyCapSats,
    maxFeeRateSatPerVbyte,
    floorPriceSatsPerCat,
    allowedCounterparties: [...allowedCounterparties],
    allowedOperations,
  };
}
