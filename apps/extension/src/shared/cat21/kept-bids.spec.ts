import { describe, expect, it } from 'vitest';

import { bidRequestOf, canBeNotedLater, createKeptBids } from './kept-bids';
import { SEND_REFUSALS, SendRefusedError } from './send-refusals';

const asked = {
  unlockId: 'unlock',
  accountId: 'f00dbabe:0',
  networkId: 'testnet4',
  catCoin: `${'bb'.repeat(32)}:0`,
};
const intent = {
  catId: 'cc'.repeat(32),
  catNumber: 7,
  expectedCatIds: ['cc'.repeat(32)],
  expectedInscriptionIds: [],
  bidSats: 30_000,
  sellerPaymentAddress: 'bc1q-seller',
  feeRate: 2,
  mode: 'autonomous',
};

describe('bidRequestOf', () => {
  it('is the same for the same values in another order', () => {
    const turned = Object.fromEntries(Object.entries(intent).reverse());
    expect(bidRequestOf({ ...asked }, turned)).toBe(bidRequestOf(asked, intent));
  });

  it.each<[string, Partial<typeof asked>, Partial<typeof intent>]>([
    ['the cat', {}, { catId: 'dd'.repeat(32) }],
    ['the coin of the cat', { catCoin: `${'ee'.repeat(32)}:0` }, {}],
    ['the amount', {}, { bidSats: 30_001 }],
    ['the seller', {}, { sellerPaymentAddress: 'bc1q-another' }],
    ['the fee rate', {}, { feeRate: 2.1 }],
    ['the account', { accountId: 'f00dbabe:1' }, {}],
    ['the network', { networkId: 'signet' }, {}],
    ['the unlock', { unlockId: 'the next one' }, {}],
  ])('is another one when %s differs', (_label, otherAsked, otherIntent) => {
    const bids = createKeptBids<string>().forCall();
    bids.set(bidRequestOf(asked, intent), 'signed');
    const other = bidRequestOf({ ...asked, ...otherAsked }, { ...intent, ...otherIntent });
    expect(bids.get(other)).toBeUndefined();
    expect(bids.get(bidRequestOf(asked, intent))).toBe('signed');
  });
});

describe('createKeptBids', () => {
  it('keeps nothing once all are forgotten, also not what a running call keeps then', () => {
    const kept = createKeptBids<string>();
    const running = kept.forCall();
    running.set('one', 'signed');
    expect(kept.forCall().get('one')).toBe('signed');
    kept.forgetAll();
    running.set('two', 'signed');
    expect(kept.forCall().size).toBe(0);
  });
});

describe('canBeNotedLater', () => {
  it('is so only while the wallet could not read its own state or the limits do not allow it', () => {
    const later = SEND_REFUSALS.filter(reason => canBeNotedLater(new SendRefusedError(reason)));
    expect(later).toEqual(['spent-coins-unreadable', 'storage-failed', 'limits-changed']);
    const wrapped = new Error('text', { cause: new SendRefusedError('spent-coins-unreadable') });
    expect(canBeNotedLater(wrapped)).toBe(true);
    expect(canBeNotedLater(new Error('text'))).toBe(false);
  });
});
