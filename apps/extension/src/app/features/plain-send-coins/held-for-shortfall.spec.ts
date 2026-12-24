import { describe, expect, it } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { coin, paymentAddress } from './plain-send-coins.fixtures';
import { heldForShortfall } from './plain-send-fees';

const free = coin('1', paymentAddress, 10_000);
const inUse = coin('2', paymentAddress, 50_000);

function sending(sats: number, isSendingMax = false) {
  const recipients = [{ address: paymentAddress, amount: createMoney(sats, 'BTC') }];
  return { recipients, isSendingMax };
}

describe('coins in use are why a send falls short', () => {
  const coins = { spendable: [free], held: 'sent' as const, heldCoins: [inUse] };

  it('when it would be covered with them', () => {
    expect(heldForShortfall(coins, 2, sending(30_000))).toBe('sent');
  });

  it('not when it would lack bitcoin with them too, at that rate', () => {
    expect(heldForShortfall(coins, 2, sending(60_000))).toBeNull();
    expect(heldForShortfall(coins, 400, sending(30_000))).toBeNull();
  });

  it('when they are all there is to send', () => {
    const all = { ...coins, spendable: [] };
    // What the coin in use leaves for the recipient at that rate.
    const everything = sending(49_780, true);
    expect(heldForShortfall(all, 2, everything)).toBe('sent');
    expect(
      heldForShortfall({ ...all, heldCoins: [{ ...inUse, value: 200 }] }, 2, everything)
    ).toBeNull();
  });

  it('not without such a coin, nor while no rate is known', () => {
    const none = { spendable: [free], held: null, heldCoins: [] };
    expect(heldForShortfall(none, 2, sending(1_000))).toBeNull();
    expect(heldForShortfall(coins, null, sending(30_000))).toBeNull();
    expect(heldForShortfall(coins, Number('x'), sending(30_000))).toBeNull();
  });
});
