import { describe, expect, it } from 'vitest';

import { SAT_AMOUNT_INPUT_ERROR } from '@app/common/sat-amount-input';

import {
  DEFAULT_WIZARD_VALUES,
  coerceAllowedOperations,
  validateAndCoerceWizardValues,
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

describe('coerceAllowedOperations', () => {
  it('returns undefined when ALL kinds are checked (= permissive)', () => {
    expect(
      coerceAllowedOperations({
        cat21_mint: true,
        cat21_transfer: true,
        cat21_create_ask: true,
        cat21_accept_bid: true,
        cat21_place_bid: true,
      })
    ).toBeUndefined();
  });

  it('returns undefined when NO kinds are checked (UI no-op; treated as permissive)', () => {
    expect(
      coerceAllowedOperations({
        cat21_mint: false,
        cat21_transfer: false,
        cat21_create_ask: false,
        cat21_accept_bid: false,
        cat21_place_bid: false,
      })
    ).toBeUndefined();
  });

  it('returns just the picked kinds on a partial selection (mint only)', () => {
    expect(
      coerceAllowedOperations({
        cat21_mint: true,
        cat21_transfer: false,
        cat21_create_ask: false,
        cat21_accept_bid: false,
        cat21_place_bid: false,
      })
    ).toEqual(['cat21_mint']);
  });

  it('preserves the AGENT_OPERATION_KINDS order regardless of selection order', () => {
    expect(
      coerceAllowedOperations({
        cat21_accept_bid: true,
        cat21_mint: true,
        cat21_create_ask: false,
        cat21_transfer: true,
        cat21_place_bid: false,
      })
    ).toEqual(['cat21_mint', 'cat21_transfer', 'cat21_accept_bid']);
  });

  it('includes cat21_place_bid in the allowlist when it is the partial pick', () => {
    expect(
      coerceAllowedOperations({
        cat21_mint: false,
        cat21_transfer: false,
        cat21_create_ask: false,
        cat21_accept_bid: false,
        cat21_place_bid: true,
      })
    ).toEqual(['cat21_place_bid']);
  });
});

describe('validateAndCoerceWizardValues: allowedOperations', () => {
  it('default wizard values (all four checked) produce a policy without allowedOperations field', () => {
    const result = validateAndCoerceWizardValues(DEFAULT_WIZARD_VALUES);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.policy.allowedOperations).toBeUndefined();
    }
  });

  it('partial selection lands on the policy as a strict allowlist', () => {
    const result = validateAndCoerceWizardValues({
      ...DEFAULT_WIZARD_VALUES,
      allowedOperations: {
        cat21_mint: true,
        cat21_transfer: true,
        cat21_create_ask: false,
        cat21_accept_bid: false,
        cat21_place_bid: false,
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.policy.allowedOperations).toEqual(['cat21_mint', 'cat21_transfer']);
    }
  });
});
