import { describe, expect, it } from 'vitest';

import { type NetworkTransaction, isSamePayment } from './same-payment';

const ALICE = `0014${'a1'.repeat(20)}`;
const BOB = `0014${'b0'.repeat(20)}`;
const ORDINALS = `5120${'0a'.repeat(32)}`;
const CHANGE = `0014${'cc'.repeat(20)}`;
const CAT_COIN = `${'11'.repeat(32)}:0`;
const FUNDING = `${'22'.repeat(32)}:1`;

/** A cat to Alice in output 0, then a payment to Bob, then change. */
const own: NetworkTransaction = {
  lockTime: 21,
  outpoints: [CAT_COIN, FUNDING],
  inputScripts: [ORDINALS, CHANGE],
  payouts: [
    { script: ALICE, sats: 546 },
    { script: BOB, sats: 2_000 },
    { script: CHANGE, sats: 700 },
  ],
};
const [cat, toBob, change] = own.payouts;

describe(isSamePayment.name, () => {
  it.each<[string, Partial<NetworkTransaction>]>([
    ['nothing differs', {}],
    ['the change pays a higher fee', { payouts: [cat, toBob, { ...change, sats: 50 }] }],
    ['the change is all fee', { payouts: [cat, toBob] }],
  ])('is so when %s', (_label, changes) => {
    expect(isSamePayment(own, { ...own, ...changes })).toBe(true);
  });

  it.each<[string, Partial<NetworkTransaction>]>([
    ['a recipient gets another amount', { payouts: [cat, { ...toBob, sats: 1_999 }, change] }],
    ['a recipient is left out', { payouts: [cat, change] }],
    ['somebody else is paid', { payouts: [cat, { ...toBob, script: ALICE }, change] }],
    ['the cat lands with the other recipient', { payouts: [toBob, cat, change] }],
    // The first output takes the first sats, and here they are not those of the cat.
    ['the cat is not the first coin', { outpoints: [FUNDING, CAT_COIN] }],
    ['it spends one more coin', { outpoints: [CAT_COIN, FUNDING, `${'33'.repeat(32)}:0`] }],
    ['it spends another coin', { outpoints: [CAT_COIN, `${'33'.repeat(32)}:0`] }],
    ['the lock time is another one', { lockTime: 0 }],
    ['it pays one more', { payouts: [cat, toBob, change, { script: ALICE, sats: 1 }] }],
    ['the rest goes elsewhere', { payouts: [cat, toBob, { ...change, script: ALICE }] }],
  ])('is not so when %s', (_label, changes) => {
    expect(isSamePayment(own, { ...own, ...changes })).toBe(false);
  });

  it('takes no last output for change that pays another address', () => {
    const paid = { ...own, payouts: [cat, toBob] };
    expect(isSamePayment(paid, { ...paid, payouts: [cat, { ...toBob, sats: 1_999 }] })).toBe(false);
    expect(isSamePayment(paid, { ...paid, payouts: [cat] })).toBe(false);
  });

  it('takes a single output for no change, also back to the own address', () => {
    const single = { ...own, payouts: [change] };
    expect(isSamePayment(single, single)).toBe(true);
    expect(isSamePayment(single, { ...single, payouts: [{ ...change, sats: 1 }] })).toBe(false);
  });
});
