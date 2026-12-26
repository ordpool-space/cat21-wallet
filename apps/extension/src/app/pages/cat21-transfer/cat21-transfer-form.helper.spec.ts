import { parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TRANSFER_FORM_VALUES,
  transferIntentFor,
  validateAndCoerceTransferForm,
} from './cat21-transfer-form.helper';

/** A cat id: the cat's mint txid. */
const CAT_ID = parseCatId('0'.repeat(64));

describe('validateAndCoerceTransferForm', () => {
  describe('happy path', () => {
    it('coerces a complete form into the cat number, recipient and fee rate', () => {
      const result = validateAndCoerceTransferForm({
        catNumber: '42',
        recipient: 'bc1qaaa',
        feeRate: '7',
      });
      expect(result).toEqual({ ok: true, catNumber: 42, recipient: 'bc1qaaa', feeRate: 7 });
    });

    it.each([
      ['0', 0],
      ['1234567', 1_234_567],
    ])('accepts the cat number %s', (input, catNumber) => {
      const result = validateAndCoerceTransferForm({
        catNumber: input,
        recipient: 'bc1qaaa',
        feeRate: '5',
      });
      expect(result).toMatchObject({ ok: true, catNumber });
    });

    it('trims whitespace on the cat number and the recipient', () => {
      const result = validateAndCoerceTransferForm({
        catNumber: '  42  ',
        recipient: '  bc1qaaa  ',
        feeRate: '5',
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.catNumber).toBe(42);
        expect(result.recipient).toBe('bc1qaaa');
      }
    });
  });

  describe('field errors', () => {
    it('rejects an empty cat number', () => {
      const result = validateAndCoerceTransferForm({
        ...DEFAULT_TRANSFER_FORM_VALUES,
        recipient: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.catNumber).toBe('Enter the cat number');
    });

    it('rejects a cat id typed where the cat number belongs', () => {
      const result = validateAndCoerceTransferForm({
        catNumber: CAT_ID,
        recipient: 'bc1qaaa',
        feeRate: '5',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.catNumber).toBe('A cat number has digits only');
    });

    it.each(['#42', '42.5', '-1', `${'a'.repeat(64)}i0`])(
      'rejects %s: a cat number has digits only',
      input => {
        const result = validateAndCoerceTransferForm({
          catNumber: input,
          recipient: 'bc1qaaa',
          feeRate: '5',
        });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.errors.catNumber).toBe('A cat number has digits only');
      }
    );

    it.each(['', '   '])('names the missing recipient for %j', recipient => {
      const result = validateAndCoerceTransferForm({ catNumber: '42', recipient, feeRate: '5' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.recipient).toBe('Recipient address is required');
    });

    it('rejects an empty recipient', () => {
      const result = validateAndCoerceTransferForm({
        catNumber: '42',
        recipient: '',
        feeRate: '5',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.recipient).toMatch(/required/);
    });

    it('rejects a fee rate below the minimum relay fee of 0.1 sat/vB', () => {
      const result = validateAndCoerceTransferForm({
        catNumber: '42',
        recipient: 'bc1qaaa',
        feeRate: '0.09',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.feeRate).toBe('Fee rate must be at least 0.1 sat/vB');
    });

    it.each([
      ['2.5', 2.5],
      ['0.1', 0.1],
    ])('accepts the fractional fee rate %s', (input, rate) => {
      const result = validateAndCoerceTransferForm({
        catNumber: '42',
        recipient: 'bc1qaaa',
        feeRate: input,
      });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.feeRate).toBe(rate);
    });
  });
});

describe('transferIntentFor', () => {
  it('builds the send intent for the looked-up cat id', () => {
    expect(transferIntentFor({ recipient: 'bc1qaaa', feeRate: 7 }, CAT_ID)).toEqual({
      catId: CAT_ID,
      recipient: 'bc1qaaa',
      feeRate: 7,
    });
  });
});
