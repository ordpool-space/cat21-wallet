import type { AgentActionKind, AgentPolicy } from 'ordpool-sdk/core';

import { SAT_AMOUNT_INPUT_ERROR, parseSatAmountInput } from '@app/common/sat-amount-input';

import { parseFeeRateField } from '../cat21-shared/fee-rate-field';
import type { RefusedForm } from '../cat21-shared/field-errors';

/**
 * The operation kinds the wizard's allowlist UI offers. Order is fixed
 * so the rendered checkboxes match the mental model of the pipeline
 * (mint → transfer → list → accept → buy). Matches the SDK's
 * `AgentActionKind` union verbatim.
 */
export const AGENT_OPERATION_KINDS: readonly AgentActionKind[] = [
  'cat21_mint',
  'cat21_transfer',
  'cat21_create_ask',
  'cat21_accept_bid',
  'cat21_place_bid',
];

/**
 * Form-values shape used by the wizard. Numeric fields hold the
 * text as typed; we coerce to numbers via
 * `validateAndCoerceWizardValues` at submit time.
 *
 * The "free-form" field `allowedCounterpartiesRaw` is split on `,` and
 * `\n` at submit. Empty (whitespace only) means "allow any".
 */
export interface AgentPolicyWizardValues {
  enabled: boolean;
  maxSpendPerActionSats: string;
  dailyCapSats: string;
  maxFeeRateSatPerVbyte: string;
  floorPriceSatsPerCat: string;
  allowedCounterpartiesRaw: string;
  /**
   * Per-operation allowlist. UI shape is `Record<kind, boolean>`
   * (one checkbox per kind); coerce time turns it into the
   * `AgentActionKind[]` the slice stores. All-true OR all-false
   * collapse to empty array (= permissive) so a wallet user who
   * doesn't care about per-kind gating doesn't need to learn what
   * the field does.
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
 */
export const DEFAULT_WIZARD_VALUES: AgentPolicyWizardValues = {
  enabled: true,
  maxSpendPerActionSats: '10000',
  dailyCapSats: '100000',
  maxFeeRateSatPerVbyte: '50',
  floorPriceSatsPerCat: '21000',
  allowedCounterpartiesRaw: '',
  // Default permissive: every kind checked. The coerce step
  // collapses "all checked" to the empty array, which the SDK
  // treats as "no allowlist; all kinds accepted".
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

/**
 * Collapse the checkbox map into the SDK's allowlist shape. Returns
 * `undefined` (= field omitted on AgentPolicy) when ALL kinds are
 * checked OR none are checked; both are "no restriction". The
 * settings UI treats those two extremes as equivalent so a user
 * staring at four checked checkboxes doesn't have to learn that
 * "all four checked" and "all four unchecked" behave the same.
 *
 * Only the partial-selection case (one to three boxes checked)
 * produces a real allowlist.
 */
/** @knipignore -- HACK Cat21: spec-only export (spec files are knip-ignored;
 * the spec covers the all-checked / none-checked collapse rule). */
export function coerceAllowedOperations(
  selection: Record<AgentActionKind, boolean>
): AgentActionKind[] | undefined {
  const picked = AGENT_OPERATION_KINDS.filter(k => selection[k]);
  if (picked.length === 0 || picked.length === AGENT_OPERATION_KINDS.length) {
    return undefined;
  }
  return picked;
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

  const allowedOperations = coerceAllowedOperations(values.allowedOperations);

  return {
    ok: true,
    policy: {
      enabled: values.enabled,
      maxSpendPerActionSats,
      dailyCapSats,
      maxFeeRateSatPerVbyte: maxFeeRate.feeRate,
      floorPriceSatsPerCat,
      allowedCounterparties,
      ...(allowedOperations !== undefined ? { allowedOperations } : {}),
    },
  };
}
