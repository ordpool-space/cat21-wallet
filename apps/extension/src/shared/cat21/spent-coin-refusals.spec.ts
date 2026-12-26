import { describe, expect, it } from 'vitest';

import { spentCoinText } from './spent-coin-refusals';

const USED_BEFORE =
  'This coin was already used in an earlier transaction of this wallet, so nothing was signed.';

describe(spentCoinText.name, () => {
  it.each([
    [
      'coin-already-spent',
      `${USED_BEFORE} Try again once that transaction has confirmed. If the network dropped it, the coin becomes free again after the wallet has checked it twice.`,
    ],
    [
      'coin-maybe-spent',
      `${USED_BEFORE} It is not certain that the earlier transaction was sent. Try again in 10 minutes.`,
    ],
    [
      'coin-free-soon',
      `${USED_BEFORE} It is not certain that the earlier transaction was sent. Try again in 2 minutes.`,
    ],
    [
      'spent-coins-unreadable',
      'The wallet could not check which coins are already spent, so nothing was signed. Try again in a moment.',
    ],
  ] as const)('tells an agent what to do next: %s', (refusal, sentence) => {
    expect(spentCoinText(refusal)).toBe(`${refusal}: ${sentence}`);
  });
});
