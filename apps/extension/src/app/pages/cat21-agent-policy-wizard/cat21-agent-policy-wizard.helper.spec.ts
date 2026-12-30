import type { AgentPolicy } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { AGENT_OPERATION_KINDS } from '@shared/cat21/stored-agent-policy';

import { SAT_AMOUNT_INPUT_ERROR } from '@app/common/sat-amount-input';

import {
  DEFAULT_WIZARD_VALUES,
  isFromThisForm,
  storedBeside,
  validateAndCoerceWizardValues,
  wizardValuesOf,
} from './cat21-agent-policy-wizard.helper';

describe('validateAndCoerceWizardValues', () => {
  describe('happy path', () => {
    it('coerces sat fields to numbers and trims allowed-counterparties', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        allowedCounterpartiesRaw: ' bc1qaaa , \n bc1qbbb \n ',
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.policy).toEqual({
          enabled: true,
          maxSpendPerActionSats: 10_000,
          dailyCapSats: 100_000,
          maxFeeRateSatPerVbyte: 50,
          floorPriceSatsPerCat: 21_000,
          allowedCounterparties: ['bc1qaaa', 'bc1qbbb'],
          allowedOperations: [...AGENT_OPERATION_KINDS],
        });
      }
    });

    it('passes the default values to a real AgentPolicy with no errors', () => {
      const result = validateAndCoerceWizardValues(DEFAULT_WIZARD_VALUES);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.policy.allowedCounterparties).toEqual([]);
      }
    });

    it('accepts enabled === false (lets users pre-save a policy off)', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        enabled: false,
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.policy.enabled).toBe(false);
      }
    });
  });

  describe('field errors', () => {
    it('rejects non-positive per-action cap', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        maxSpendPerActionSats: '0',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.maxSpendPerActionSats).toMatch(/Per-action cap/);
      }
    });

    it('rejects decimal sats (must be integer)', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        dailyCapSats: '100.5',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.dailyCapSats).toBe(SAT_AMOUNT_INPUT_ERROR);
      }
    });

    it('rejects non-numeric strings', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        maxFeeRateSatPerVbyte: 'fifty',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.maxFeeRateSatPerVbyte).toMatch(/Max fee-rate/);
      }
    });

    it('rejects daily cap below per-action cap', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        maxSpendPerActionSats: '50000',
        dailyCapSats: '10000',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.dailyCapSats).toMatch(/Daily cap must be at least/);
      }
    });

    it('accepts a fractional fee-rate ceiling and rejects one below the 0.1 sat/vB minimum', () => {
      const fractional = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        maxFeeRateSatPerVbyte: '0.5',
      });
      expect(fractional.ok).toBe(true);
      if (fractional.ok) expect(fractional.policy.maxFeeRateSatPerVbyte).toBe(0.5);
      const below = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        maxFeeRateSatPerVbyte: '0.09',
      });
      expect(below.ok).toBe(false);
      if (!below.ok) {
        expect(below.errors.maxFeeRateSatPerVbyte).toBe(
          'Max fee-rate must be at least 0.1\u00A0sat/vB'
        );
      }
    });

    it('returns ALL field errors at once (not just the first)', () => {
      // Wizard UX preference: show every error simultaneously so the
      // user can fix the whole form in one pass.
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        maxSpendPerActionSats: 'abc',
        dailyCapSats: '-1',
        maxFeeRateSatPerVbyte: '0',
        floorPriceSatsPerCat: '0.5',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.maxSpendPerActionSats).toBeDefined();
        expect(result.errors.dailyCapSats).toBeDefined();
        expect(result.errors.maxFeeRateSatPerVbyte).toBeDefined();
        expect(result.errors.floorPriceSatsPerCat).toBeDefined();
      }
    });
  });

  describe('the three sats limits', () => {
    const limits = ['maxSpendPerActionSats', 'dailyCapSats', 'floorPriceSatsPerCat'] as const;

    it.each(limits)('%s: digits with spaces are the amount', field => {
      const result = validateAndCoerceWizardValues({ ...DEFAULT_WIZARD_VALUES, [field]: '50 000' });
      expect(result.ok ? result.policy[field] : result.errors).toBe(50_000);
    });

    it.each(limits.flatMap(field => ['21,000', '21.000', '1e6', '-5'].map(text => [field, text])))(
      '%s: %j is refused with the sentence',
      (field, text) => {
        const result = validateAndCoerceWizardValues({ ...DEFAULT_WIZARD_VALUES, [field]: text });
        expect(result.ok ? null : result.errors).toMatchObject({ [field]: SAT_AMOUNT_INPUT_ERROR });
      }
    );

    it.each(limits)('%s: an empty field is refused as missing, neither 0 nor no limit', field => {
      const result = validateAndCoerceWizardValues({ ...DEFAULT_WIZARD_VALUES, [field]: '' });
      if (result.ok) throw new Error('taken');
      expect(result.errors[field]).toMatch(/ is missing$/u);
      expect(result.empty).toEqual([field]);
    });
  });

  describe('allowed-counterparties parsing', () => {
    it('handles a single comma-separated line', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        allowedCounterpartiesRaw: 'a,b,c',
      });
      if (result.ok) {
        expect(result.policy.allowedCounterparties).toEqual(['a', 'b', 'c']);
      }
    });

    it('handles newline-separated entries', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        allowedCounterpartiesRaw: 'a\nb\nc',
      });
      if (result.ok) {
        expect(result.policy.allowedCounterparties).toEqual(['a', 'b', 'c']);
      }
    });

    it('treats whitespace-only as "allow any" (empty list)', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        allowedCounterpartiesRaw: '   \n  \n  ',
      });
      if (result.ok) {
        expect(result.policy.allowedCounterparties).toEqual([]);
      }
    });

    it('drops duplicate-trim entries silently (caller can refuse blanks)', () => {
      const result = validateAndCoerceWizardValues({
        ...DEFAULT_WIZARD_VALUES,
        allowedCounterpartiesRaw: 'a,,b,\n,c',
      });
      if (result.ok) {
        expect(result.policy.allowedCounterparties).toEqual(['a', 'b', 'c']);
      }
    });
  });
});

describe('the allowed actions', () => {
  type Ticked = typeof DEFAULT_WIZARD_VALUES.allowedOperations;
  const none: Ticked = {
    cat21_mint: false,
    cat21_transfer: false,
    cat21_create_ask: false,
    cat21_accept_bid: false,
    cat21_place_bid: false,
  };
  function storedFor(allowedOperations: Ticked, enabled = true) {
    const result = validateAndCoerceWizardValues({
      ...DEFAULT_WIZARD_VALUES,
      enabled,
      allowedOperations,
    });
    return result.ok ? result.policy.allowedOperations : result;
  }

  it('writes the whole list out when ALL kinds are checked', () => {
    expect(
      storedFor({
        cat21_mint: true,
        cat21_transfer: true,
        cat21_create_ask: true,
        cat21_accept_bid: true,
        cat21_place_bid: true,
      })
    ).toEqual([
      'cat21_mint',
      'cat21_transfer',
      'cat21_create_ask',
      'cat21_accept_bid',
      'cat21_place_bid',
    ]);
  });

  it('refuses agent mode when NO kinds are checked, and says what to do', () => {
    expect(storedFor(none)).toMatchObject({
      ok: false,
      errors: { allowedOperations: 'Choose at least one action, or turn agent mode off.' },
      empty: ['allowedOperations'],
    });
  });

  it('stores an empty list when NO kinds are checked and agent mode is off', () => {
    expect(storedFor(none, false)).toEqual([]);
  });

  it('returns just the picked kinds on a partial selection (mint only)', () => {
    expect(storedFor({ ...none, cat21_mint: true })).toEqual(['cat21_mint']);
  });

  it('preserves the AGENT_OPERATION_KINDS order regardless of selection order', () => {
    expect(
      storedFor({
        cat21_accept_bid: true,
        cat21_mint: true,
        cat21_create_ask: false,
        cat21_transfer: true,
        cat21_place_bid: false,
      })
    ).toEqual(['cat21_mint', 'cat21_transfer', 'cat21_accept_bid']);
  });

  it('includes cat21_place_bid in the allowlist when it is the partial pick', () => {
    expect(storedFor({ ...none, cat21_place_bid: true })).toEqual(['cat21_place_bid']);
  });

  it('the proposed limits have the list written out', () => {
    expect(storedFor(DEFAULT_WIZARD_VALUES.allowedOperations)).toHaveLength(5);
  });

  it('partial selection lands on the policy as a strict allowlist', () => {
    expect(storedFor({ ...none, cat21_mint: true, cat21_transfer: true })).toEqual([
      'cat21_mint',
      'cat21_transfer',
    ]);
  });
});

describe('wizardValuesOf: the form of what is stored', () => {
  const stored = {
    enabled: true,
    maxSpendPerActionSats: 1_000,
    dailyCapSats: 5_000,
    maxFeeRateSatPerVbyte: 2.5,
    floorPriceSatsPerCat: 21_000,
    allowedCounterparties: ['bc1qa', 'bc1qb'],
  };
  function ticked(values: ReturnType<typeof wizardValuesOf>) {
    return Object.entries(values.allowedOperations).flatMap(([kind, on]) => (on ? [kind] : []));
  }

  it('shows the stored numbers, addresses and actions', () => {
    const values = wizardValuesOf({ ...stored, allowedOperations: ['cat21_transfer'] });
    expect(values).toMatchObject({
      enabled: true,
      maxSpendPerActionSats: '1000',
      dailyCapSats: '5000',
      maxFeeRateSatPerVbyte: '2.5',
      floorPriceSatsPerCat: '21000',
      allowedCounterpartiesRaw: 'bc1qa\nbc1qb',
    });
    expect(ticked(values)).toEqual(['cat21_transfer']);
  });

  it('without a list: agent mode off and nothing ticked, the numbers stay', () => {
    const values = wizardValuesOf(stored);
    expect([values.enabled, ticked(values), values.dailyCapSats]).toEqual([false, [], '5000']);
  });

  it('an unreadable entry opens with agent mode off and nothing ticked', () => {
    const damaged = JSON.parse('{"enabled":true,"dailyCapSats":"lots"}');
    const values = wizardValuesOf(damaged);
    expect([values.enabled, ticked(values)]).toEqual([false, []]);
  });

  it('an account without limits gets the proposal', () => {
    expect(wizardValuesOf('none')).toEqual(DEFAULT_WIZARD_VALUES);
  });
});

const OPENED: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 1_000,
  dailyCapSats: 5_000,
  maxFeeRateSatPerVbyte: 2.5,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: ['bc1qa', 'bc1qb'],
  allowedOperations: ['cat21_transfer'],
};

describe('isFromThisForm: stored limits the form did not expect', () => {
  const tighter = { ...OPENED, dailyCapSats: 2_000 };
  const off = { ...tighter, enabled: false };

  it.each([
    ['an earlier save of the form', tighter, OPENED, [tighter, off], true],
    [
      'the opened limits turned off by the form',
      { ...OPENED, enabled: false },
      OPENED,
      [off],
      true,
    ],
    ['the same without a try to turn off', { ...OPENED, enabled: false }, OPENED, [tighter], false],
    ['limits nobody here typed', { ...OPENED, dailyCapSats: 9_000 }, OPENED, [tighter, off], false],
    ['no limits any more', 'none' as const, OPENED, [tighter, off], false],
    ['an entry that cannot be read', 'unreadable' as const, 'none' as const, [off], false],
  ])('%s', (_name, stored, openedWith, tried, expected) => {
    expect(isFromThisForm(stored, { openedWith, tried })).toBe(expected);
  });
});

describe('storedBeside: what the fields say about the stored limits', () => {
  const typed = wizardValuesOf(OPENED);

  it('nothing where they are the same, also with other spaces and line breaks', () => {
    const spaced = { ...typed, dailyCapSats: ' 5000 ', allowedCounterpartiesRaw: 'bc1qa, bc1qb,' };
    expect(storedBeside(OPENED, spaced)).toEqual({});
  });

  it('names every field that differs', () => {
    const stored: AgentPolicy = {
      enabled: false,
      maxSpendPerActionSats: 900,
      dailyCapSats: 4_000,
      maxFeeRateSatPerVbyte: 3,
      floorPriceSatsPerCat: 30_000,
      allowedCounterparties: ['bc1qc', 'bc1qd'],
      allowedOperations: ['cat21_mint'],
    };
    expect(storedBeside(stored, typed)).toEqual({
      enabled: 'off',
      maxSpendPerActionSats: '900',
      dailyCapSats: '4000',
      maxFeeRateSatPerVbyte: '3',
      floorPriceSatsPerCat: '30000',
      allowedCounterpartiesRaw: 'bc1qc, bc1qd',
      cat21_mint: 'on',
      cat21_transfer: 'off',
    });
  });

  it('an empty list of addresses means any address', () => {
    expect(storedBeside({ ...OPENED, allowedCounterparties: [] }, typed)).toEqual({
      allowedCounterpartiesRaw: 'any address',
    });
  });

  it('nothing without limits that can be read', () => {
    expect(storedBeside('none', typed)).toEqual({});
    expect(storedBeside('unreadable', typed)).toEqual({});
  });
});
