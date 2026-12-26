import { parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { SAT_AMOUNT_INPUT_ERROR } from '@app/common/sat-amount-input';

import {
  DEFAULT_CREATE_ASK_FORM_VALUES,
  createAskIntentFor,
  ownPayoutError,
  validateAndCoerceCreateAskForm,
} from './cat21-create-ask-form.helper';

/** A cat id: the cat's mint txid. */
const CAT_ID = parseCatId('0'.repeat(64));

describe('validateAndCoerceCreateAskForm', () => {
  describe('happy path', () => {
    it('coerces a complete form into the cat number, price and payment address', () => {
      const result = validateAndCoerceCreateAskForm({
        catNumber: '42',
        priceSats: '50000',
        paymentAddress: 'bc1qaaa',
      });
      expect(result).toEqual({
        ok: true,
        catNumber: 42,
        priceSats: 50_000,
        paymentAddress: 'bc1qaaa',
      });
    });

    it('accepts the postage floor (546 sats) exactly', () => {
      const result = validateAndCoerceCreateAskForm({
        catNumber: '42',
        priceSats: '546',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(true);
    });

    it('trims whitespace', () => {
      const result = validateAndCoerceCreateAskForm({
        catNumber: '  42  ',
        priceSats: '21000',
        paymentAddress: '  bc1qaaa  ',
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.catNumber).toBe(42);
        expect(result.paymentAddress).toBe('bc1qaaa');
      }
    });
  });

  describe('field errors', () => {
    it('rejects an empty cat number', () => {
      const result = validateAndCoerceCreateAskForm({
        ...DEFAULT_CREATE_ASK_FORM_VALUES,
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.catNumber).toBe('Enter the cat number');
    });

    it('suggests no price: the default form asks the seller for one', () => {
      expect(DEFAULT_CREATE_ASK_FORM_VALUES.priceSats).toBe('');
      const result = validateAndCoerceCreateAskForm({
        ...DEFAULT_CREATE_ASK_FORM_VALUES,
        catNumber: '42',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.priceSats).toBe('Enter a price');
        expect(result.empty).toEqual(['priceSats']);
      }
    });

    it('rejects a malformed cat number', () => {
      const result = validateAndCoerceCreateAskForm({
        catNumber: 'not-a-cat-number',
        priceSats: '21000',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.catNumber).toBe('A cat number has digits only');
    });

    it('rejects a cat id typed where the cat number belongs', () => {
      const result = validateAndCoerceCreateAskForm({
        catNumber: CAT_ID,
        priceSats: '21000',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.catNumber).toBe('A cat number has digits only');
    });

    it('rejects a price below the 546 postage floor', () => {
      const result = validateAndCoerceCreateAskForm({
        catNumber: '42',
        priceSats: '500',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.priceSats).toBe('Price must be at least 546\u00A0sat');
    });

    it('rejects a fractional price', () => {
      const result = validateAndCoerceCreateAskForm({
        catNumber: '42',
        priceSats: '21000.5',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.priceSats).toBe(SAT_AMOUNT_INPUT_ERROR);
    });

    it('rejects a non-positive price', () => {
      const result = validateAndCoerceCreateAskForm({
        catNumber: '42',
        priceSats: '0',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.priceSats).toBe('Price must be at least 546\u00A0sat');
    });

    it('rejects an empty payment address', () => {
      const result = validateAndCoerceCreateAskForm({
        catNumber: '42',
        priceSats: '21000',
        paymentAddress: '',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.paymentAddress).toMatch(/required/);
    });
  });
});

describe('createAskIntentFor', () => {
  it('names the looked-up cat as the one to list, and no ord inscription', () => {
    expect(createAskIntentFor({ priceSats: 50_000, paymentAddress: 'bc1qaaa' }, CAT_ID)).toEqual({
      catId: CAT_ID,
      priceSats: 50_000,
      paymentAddress: 'bc1qaaa',
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
    });
  });
});

describe('ownPayoutError: an ask pays this wallet', () => {
  const OWN = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

  it("accepts the wallet's own payment address, surrounding spaces aside", () => {
    expect(ownPayoutError(` ${OWN} `, OWN)).toBeUndefined();
  });

  it('names the address to use when another one is entered', () => {
    expect(ownPayoutError('bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g', OWN)).toBe(
      `Use this wallet's payment address (${OWN}): an ask that pays elsewhere cannot be sold from this wallet.`
    );
  });
});
