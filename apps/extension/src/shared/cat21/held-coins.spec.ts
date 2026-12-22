import { describe, expect, it } from 'vitest';

import { heldCoins } from './held-coins';

describe('coins kept from the agent while an earlier transaction may have spent them', () => {
  const sent = { value: 1_000, outcome: 'sent' } as const;
  const unclear = { value: 20_000, outcome: 'unclear' } as const;
  const later = 'Some coins are held back, because an earlier transaction ';

  it.each([
    [[unclear], 20_000, `${later}may have spent them. Try again in 10 minutes.`],
    [[sent, unclear], 21_000, `${later}may have spent them. Try again in 10 minutes.`],
    [
      [sent, sent],
      2_000,
      `${later}spent them. Try again once that transaction has confirmed. If it was dropped, the coins are free again within about an hour.`,
    ],
  ])('%j', (coins, sats, message) => {
    expect(heldCoins(coins)).toEqual({ sats, message });
  });

  it('says nothing when none is held', () => {
    expect(heldCoins([])).toBeNull();
  });
});
