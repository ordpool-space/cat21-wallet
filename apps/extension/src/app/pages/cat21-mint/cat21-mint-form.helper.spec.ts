import { describe, expect, it } from 'vitest';

import { SAT_AMOUNT_INPUT_ERROR } from '@app/common/sat-amount-input';

import { DEFAULT_MINT_FORM_VALUES, validateAndCoerceMintForm } from './cat21-mint-form.helper';

describe('validateAndCoerceMintForm', () => {
  describe('happy path', () => {
    it('coerces the minimum-viable form into an intent (no tip)', () => {
      const result = validateAndCoerceMintForm({
        ...DEFAULT_MINT_FORM_VALUES,
        recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.intent).toEqual({
          recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          feeRate: 5,
        });
      }
    });

    it('attaches a tip when both address and value are present', () => {
      const result = validateAndCoerceMintForm({
        recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
        feeRate: '10',
        tipAddress: 'bc1qother',
        tipValueSats: '1000',
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.intent.tip).toEqual({ address: 'bc1qother', value: 1000 });
      }
    });

    it('trims whitespace on the recipient + tip address', () => {
      const result = validateAndCoerceMintForm({
        ...DEFAULT_MINT_FORM_VALUES,
        recipient: '  bc1qaaa  ',
        tipAddress: '  bc1qbbb  ',
        tipValueSats: '500',
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.intent.recipient).toBe('bc1qaaa');
        expect(result.intent.tip?.address).toBe('bc1qbbb');
      }
    });
  });

  describe('field errors', () => {
    it.each(['', '   '])('names the missing recipient for %j', recipient => {
      const result = validateAndCoerceMintForm({ ...DEFAULT_MINT_FORM_VALUES, recipient });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.recipient).toBe('Recipient address is required');
    });

    it('rejects an empty recipient', () => {
      const result = validateAndCoerceMintForm({
        ...DEFAULT_MINT_FORM_VALUES,
        recipient: '',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.recipient).toMatch(/required/);
      }
    });

    it('rejects a whitespace-only recipient', () => {
      const result = validateAndCoerceMintForm({
        ...DEFAULT_MINT_FORM_VALUES,
        recipient: '   ',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.recipient).toMatch(/required/);
      }
    });

    it.each([
      ['1.5', 1.5],
      ['0.1', 0.1],
    ])('accepts the fractional fee rate %s', (input, rate) => {
      const result = validateAndCoerceMintForm({
        ...DEFAULT_MINT_FORM_VALUES,
        recipient: 'bc1qaaa',
        feeRate: input,
      });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.intent.feeRate).toBe(rate);
    });

    it('rejects a fee rate below the minimum relay fee of 0.1 sat/vB', () => {
      const result = validateAndCoerceMintForm({
        ...DEFAULT_MINT_FORM_VALUES,
        recipient: 'bc1qaaa',
        feeRate: '0.09',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.feeRate).toBe('Fee rate must be at least 0.1\u00A0sat/vB');
      }
    });

    it('rejects a non-positive fee rate', () => {
      const result = validateAndCoerceMintForm({
        ...DEFAULT_MINT_FORM_VALUES,
        recipient: 'bc1qaaa',
        feeRate: '0',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.feeRate).toBe('Fee rate must be at least 0.1\u00A0sat/vB');
      }
    });

    it('rejects a partial tip (address only)', () => {
      const result = validateAndCoerceMintForm({
        ...DEFAULT_MINT_FORM_VALUES,
        recipient: 'bc1qaaa',
        tipAddress: 'bc1qother',
        tipValueSats: '',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.tipAddress).toMatch(/both/);
        expect(result.errors.tipValueSats).toMatch(/both/);
      }
    });

    it('rejects a partial tip (value only)', () => {
      const result = validateAndCoerceMintForm({
        ...DEFAULT_MINT_FORM_VALUES,
        recipient: 'bc1qaaa',
        tipAddress: '',
        tipValueSats: '1000',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.tipAddress).toMatch(/both/);
      }
    });

    it('rejects a zero or non-integer tip value', () => {
      const zero = validateAndCoerceMintForm({
        recipient: 'bc1qaaa',
        feeRate: '5',
        tipAddress: 'bc1qother',
        tipValueSats: '0',
      });
      expect(zero.ok).toBe(false);
      if (!zero.ok) expect(zero.errors.tipValueSats).toBe('Tip must be a positive integer (sat)');

      const frac = validateAndCoerceMintForm({
        recipient: 'bc1qaaa',
        feeRate: '5',
        tipAddress: 'bc1qother',
        tipValueSats: '1.5',
      });
      expect(frac.ok).toBe(false);
      if (!frac.ok) expect(frac.errors.tipValueSats).toBe(SAT_AMOUNT_INPUT_ERROR);
    });
  });

  describe('default values', () => {
    it('default values produce an error (empty recipient); the user must type one', () => {
      const result = validateAndCoerceMintForm(DEFAULT_MINT_FORM_VALUES);
      expect(result.ok).toBe(false);
    });
  });
});
