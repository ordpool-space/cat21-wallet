import { describe, expect, it } from 'vitest';

import { otherAddressFunds } from './other-address-funds';

const PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

describe(otherAddressFunds.name, () => {
  it('names the sats, grouped as every amount of the dialog, and the full payment address', () => {
    expect(otherAddressFunds(40_000, PAYMENT)).toEqual({
      sats: 40_000,
      paymentAddress: PAYMENT,
      message: `Up to 40\u00a0000\u00a0sats sit at other addresses of this account and cannot pay here. To use them, first send everything to your own address ${PAYMENT} with "Send max".`,
    });
  });

  it('uses the singular for 1 sat', () => {
    expect(otherAddressFunds(1, PAYMENT)?.message).toBe(
      `Up to 1\u00a0sat sits at other addresses of this account and cannot pay here. To use it, first send everything to your own address ${PAYMENT} with "Send max".`
    );
  });

  it('is absent without such sats', () => {
    expect(otherAddressFunds(0, PAYMENT)).toBeNull();
  });
});
