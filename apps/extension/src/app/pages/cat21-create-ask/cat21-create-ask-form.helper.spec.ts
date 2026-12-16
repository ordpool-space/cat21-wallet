import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CREATE_ASK_FORM_VALUES,
  ownPayoutError,
  validateAndCoerceCreateAskForm,
} from './cat21-create-ask-form.helper';

const VALID_CAT_ID = `${'0'.repeat(64)}i0`;

describe('validateAndCoerceCreateAskForm', () => {
  describe('happy path', () => {
    it('coerces a complete form into an intent', () => {
      const result = validateAndCoerceCreateAskForm({
        catId: VALID_CAT_ID,
        priceSats: '50000',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.intent).toEqual({
          catId: VALID_CAT_ID,
          priceSats: 50_000,
          paymentAddress: 'bc1qaaa',
          expectedInscriptionIds: [VALID_CAT_ID],
        });
      }
    });

    it('accepts the postage floor (546 sats) exactly', () => {
      const result = validateAndCoerceCreateAskForm({
        catId: VALID_CAT_ID,
        priceSats: '546',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(true);
    });

    it('trims whitespace', () => {
      const result = validateAndCoerceCreateAskForm({
        catId: `  ${VALID_CAT_ID}  `,
        priceSats: '21000',
        paymentAddress: '  bc1qaaa  ',
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.intent.catId).toBe(VALID_CAT_ID);
        expect(result.intent.paymentAddress).toBe('bc1qaaa');
      }
    });
  });

  describe('field errors', () => {
    it('rejects an empty catId', () => {
      const result = validateAndCoerceCreateAskForm({
        ...DEFAULT_CREATE_ASK_FORM_VALUES,
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.catId).toMatch(/required/);
    });

    it('rejects a malformed catId', () => {
      const result = validateAndCoerceCreateAskForm({
        catId: 'not-a-cat-id',
        priceSats: '21000',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.catId).toMatch(/64-hex-txid/);
    });

    it('rejects a price below the 546 postage floor', () => {
      const result = validateAndCoerceCreateAskForm({
        catId: VALID_CAT_ID,
        priceSats: '500',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok)
        expect(result.errors.priceSats).toBe('Price must be at least 546\u00A0sat (postage floor)');
    });

    it('rejects a fractional price', () => {
      const result = validateAndCoerceCreateAskForm({
        catId: VALID_CAT_ID,
        priceSats: '21000.5',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok)
        expect(result.errors.priceSats).toBe('Price must be a positive integer (sat)');
    });

    it('rejects a non-positive price', () => {
      const result = validateAndCoerceCreateAskForm({
        catId: VALID_CAT_ID,
        priceSats: '0',
        paymentAddress: 'bc1qaaa',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.priceSats).toMatch(/positive integer/);
    });

    it('rejects an empty payment address', () => {
      const result = validateAndCoerceCreateAskForm({
        catId: VALID_CAT_ID,
        priceSats: '21000',
        paymentAddress: '',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.paymentAddress).toMatch(/required/);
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
