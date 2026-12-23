import { expect, it } from 'vitest';

import { notEnoughText } from './not-enough-text';

it('says why coins are missing while a transaction of this wallet holds them', () => {
  expect(notEnoughText('sent', 'Insufficient funds')).toBe(
    'Some of your coins are used by a transaction that is still waiting for a block. Try again once it is confirmed.'
  );
  expect(notEnoughText('unclear', 'Insufficient funds')).toBe(
    'Some of your coins may already be used by an earlier transaction. Try again in about 10 minutes.'
  );
});

it('keeps the words of the screen when no coin is held', () => {
  expect(notEnoughText(null, 'Insufficient funds')).toBe('Insufficient funds');
  expect(notEnoughText(undefined, 'Insufficient funds')).toBe('Insufficient funds');
});

it('names two minutes only once the network has said that the coins are unspent', () => {
  expect(notEnoughText('soon-free', 'Insufficient funds')).toBe(
    'Some of your coins may already be used by an earlier transaction. Try again in about 2 minutes.'
  );
});
