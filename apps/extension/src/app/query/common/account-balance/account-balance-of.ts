import type { Money } from '@leather.io/models';
import type { AccountAvailableBalance } from '@leather.io/services';

import type { PricedBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';

/* HACK -- Cat21: an account's total and available balance from its BTC balance:
   in dollars, or in BTC while no price is known. */

export function totalOf({ btc, quote }: PricedBtcBalance): Money {
  return (quote ?? btc).totalBalance;
}

/** Unknown, with the count and the causes, while a coin could not be checked. */
export function availableOf({ btc, quote, unchecked }: PricedBtcBalance): AccountAvailableBalance {
  if (unchecked.length > 0) {
    return {
      state: 'unchecked',
      uncheckedCount: unchecked.length,
      causes: [...new Set(unchecked.map(({ cause }) => cause))],
    };
  }
  return { state: 'known', value: (quote ?? btc).availableBalance };
}
