import type { AgentActionKind, AgentPolicy } from 'ordpool-sdk/core';

import { AGENT_OPERATION_KINDS, readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';

import { SAT_AMOUNT_INPUT_ERROR, parseSatAmountInput } from '@app/common/sat-amount-input';

import { parseFeeRateField } from '../cat21-shared/fee-rate-field';
import type { RefusedForm } from '../cat21-shared/field-errors';

/**
 * Form-values shape used by the wizard. Numeric fields hold the
 * text as typed; we coerce to numbers via
 * `validateAndCoerceWizardValues` at submit time.
 *
 * The "free-form" field `allowedCounterpartiesRaw` is split on `,` and
 * `\n` at submit. Empty (whitespace only) means "allow any".
 */
interface AgentPolicyWizardValues {
  enabled: boolean;
  maxSpendPerActionSats: string;
  dailyCapSats: string;
  maxFeeRateSatPerVbyte: string;
  floorPriceSatsPerCat: string;
  allowedCounterpartiesRaw: string;
  /**
   * One checkbox per action. The ticked ones are stored as an explicit list,
   * also when all are ticked, so an action the wallet gains later is not
   * allowed until somebody ticks it.
   */
  allowedOperations: Record<AgentActionKind, boolean>;
}

/**
 * Sane defaults the wizard pre-fills. Bias toward conservative caps so
 * a user who clicks-through-without-thinking gets a "small dosage" of
 * autonomy rather than a wide-open agent.
 *
 *   - per-action cap: 10 000 sats, about a single mint at 5 sat/vB
 *   - daily cap: 100 000 sats, ten mints / day
 *   - fee-rate: 50 sat/vB, well above current mainnet floors without
 *     being a runaway-bid surface
 *   - floor price: 21 000 sats, anchored to CAT-21 lore
 *
 * @knipignore -- used in this file; exported for its spec.
 */
export const DEFAULT_WIZARD_VALUES: AgentPolicyWizardValues = {
  enabled: true,
  maxSpendPerActionSats: '10000',
  dailyCapSats: '100000',
  maxFeeRateSatPerVbyte: '50',
  floorPriceSatsPerCat: '21000',
  allowedCounterpartiesRaw: '',
  // Every action ticked. This proposal is the only place the wallet itself
  // chooses limits; nothing is stored before the person saves them.
  allowedOperations: {
    cat21_mint: true,
    cat21_transfer: true,
    cat21_create_ask: true,
    cat21_accept_bid: true,
    cat21_place_bid: true,
  },
};

type SatLimitField = 'maxSpendPerActionSats' | 'dailyCapSats' | 'floorPriceSatsPerCat';

type AgentPolicyValidationResult =
  | { ok: true; policy: AgentPolicy }
  | RefusedForm<keyof AgentPolicyWizardValues>;

/** What the page says above the checkboxes. */
export const ALLOWED_ACTIONS_NOTE =
  'Choose which actions are allowed, then save. An action that is not ticked is also blocked when you do it yourself.';

/** What the page says instead of taking a form that turns agent mode on without an action. */
const NO_ACTION_ALLOWED = 'Choose at least one action, or turn agent mode off.';

function tickedOnly(allowed: readonly AgentActionKind[]): Record<AgentActionKind, boolean> {
  return {
    cat21_mint: allowed.includes('cat21_mint'),
    cat21_transfer: allowed.includes('cat21_transfer'),
    cat21_create_ask: allowed.includes('cat21_create_ask'),
    cat21_accept_bid: allowed.includes('cat21_accept_bid'),
    cat21_place_bid: allowed.includes('cat21_place_bid'),
  };
}

/**
 * The form for an account's stored limits as they count
 * (`readStoredAgentPolicy`), or the proposal for an account without any. For an
 * entry that cannot be read the numbers are the proposal's, agent mode is off
 * and no action is ticked: the person chooses anew.
 */
export function wizardValuesOf(
  stored: AgentPolicy | 'unreadable' | undefined
): AgentPolicyWizardValues {
  if (stored === undefined) return DEFAULT_WIZARD_VALUES;
  const policy = readStoredAgentPolicy(stored);
  if (policy === null) {
    return { ...DEFAULT_WIZARD_VALUES, enabled: false, allowedOperations: tickedOnly([]) };
  }
  return {
    enabled: policy.enabled,
    maxSpendPerActionSats: String(policy.maxSpendPerActionSats),
    dailyCapSats: String(policy.dailyCapSats),
    maxFeeRateSatPerVbyte: String(policy.maxFeeRateSatPerVbyte),
    floorPriceSatsPerCat: String(policy.floorPriceSatsPerCat),
    allowedCounterpartiesRaw: policy.allowedCounterparties.join('\n'),
    allowedOperations: tickedOnly(policy.allowedOperations),
  };
}

/**
 * Coerce + validate the wizard's form values into a real `AgentPolicy`.
 * Returns either the coerced policy (on success) OR per-field error
 * strings the wizard can drop next to each input.
 *
 * Rules:
 *   - the three sat fields: whole sats above 0 (`parseSatAmountInput`); an
 *     empty one is refused, never read as 0 or as "no limit"
 *   - the fee-rate ceiling: a relayable rate, fractional allowed, from the
 *     minimum relay fee up (`isRelayableFeeRate`, the SDK gate's own floor)
 *   - `allowedCounterpartiesRaw`: split on `,` and `\n`, trim, drop
 *     empties. Non-empty entries pass through verbatim; address-shape
 *     validation lives elsewhere (the SDK's bid validator checks
 *     `seller === buyer` and similar at sign time).
 *   - `enabled === false` is allowed (lets the user "save off" a policy
 *     with caps pre-set, ready to flip on later).
 *   - `enabled` needs at least one ticked action.
 */
export function validateAndCoerceWizardValues(
  values: AgentPolicyWizardValues
): AgentPolicyValidationResult {
  const empty: (keyof AgentPolicyWizardValues)[] = [];
  const errors: AgentPolicyValidationResult & { ok: false } = {
    ok: false,
    empty,
    errors: {
      enabled: undefined,
      maxSpendPerActionSats: undefined,
      dailyCapSats: undefined,
      maxFeeRateSatPerVbyte: undefined,
      floorPriceSatsPerCat: undefined,
      allowedCounterpartiesRaw: undefined,
      allowedOperations: undefined,
    },
  };

  function coerceLimit(field: SatLimitField, label: string): number | null {
    const limit = parseSatAmountInput(values[field]);
    if (limit.kind === 'amount' && limit.sats > 0) return limit.sats;
    if (limit.kind === 'empty') empty.push(field);
    errors.errors[field] = {
      amount: `${label} must be a positive integer (sat)`,
      empty: `${label} is missing`,
      invalid: SAT_AMOUNT_INPUT_ERROR,
    }[limit.kind];
    return null;
  }

  const maxSpendPerActionSats = coerceLimit('maxSpendPerActionSats', 'Per-action cap');
  const dailyCapSats = coerceLimit('dailyCapSats', 'Daily cap');
  const maxFeeRate = parseFeeRateField(values.maxFeeRateSatPerVbyte, 'Max fee-rate');
  if (!maxFeeRate.ok) errors.errors.maxFeeRateSatPerVbyte = maxFeeRate.error;
  const floorPriceSatsPerCat = coerceLimit('floorPriceSatsPerCat', 'Floor price per cat');

  const allowedCounterparties = values.allowedCounterpartiesRaw
    .split(/[,\n]+/u)
    .map(addr => addr.trim())
    .filter(addr => addr.length > 0);

  const allowedOperations = AGENT_OPERATION_KINDS.filter(kind => values.allowedOperations[kind]);
  if (values.enabled && allowedOperations.length === 0) {
    errors.errors.allowedOperations = NO_ACTION_ALLOWED;
    empty.push('allowedOperations');
    return errors;
  }

  if (
    maxSpendPerActionSats === null ||
    dailyCapSats === null ||
    !maxFeeRate.ok ||
    floorPriceSatsPerCat === null
  ) {
    return errors;
  }

  // dailyCap must be at least per-action cap, otherwise a single action
  // can violate the daily limit on first use. Defensive sanity, not a
  // protocol invariant.
  if (dailyCapSats < maxSpendPerActionSats) {
    return {
      ...errors,
      errors: {
        ...errors.errors,
        dailyCapSats: 'Daily cap must be at least the per-action cap',
      },
    };
  }

  return {
    ok: true,
    policy: {
      enabled: values.enabled,
      maxSpendPerActionSats,
      dailyCapSats,
      maxFeeRateSatPerVbyte: maxFeeRate.feeRate,
      floorPriceSatsPerCat,
      allowedCounterparties,
      allowedOperations,
    },
  };
}
