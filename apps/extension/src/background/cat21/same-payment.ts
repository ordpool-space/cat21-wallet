import type { Payout } from '@shared/cat21/spent-outpoints';

/** What a transaction does: its lock time, the coins it spends and what it pays, both in order. */
export interface PaymentParts {
  lockTime: number;
  outpoints: string[];
  payouts: Payout[];
}

/** One as the network has it, with the script of each coin it spends. */
export interface NetworkTransaction extends PaymentParts {
  inputScripts: string[];
}

function isSamePayout(a: Payout | undefined, b: Payout | undefined) {
  return a?.script === b?.script && a?.sats === b?.sats;
}

/**
 * Whether `other` does all that `own` does, for a higher fee at most: the same coins in the
 * same order, the same lock time and the same outputs, script and amount. Only change may be
 * smaller or gone: the last of several outputs, back to an address whose coins are spent.
 *
 * Every sat before the change then lands where `own` puts it, so a cat or another asset does
 * too, without a look at what the coins carry. With other coins, or in another order, nobody
 * can say that here, so it counts as another payment.
 */
export function isSamePayment(own: PaymentParts, other: NetworkTransaction): boolean {
  if (own.lockTime !== other.lockTime) return false;
  if (own.outpoints.join() !== other.outpoints.join()) return false;
  const last = own.payouts.at(-1);
  const hasChange =
    own.payouts.length > 1 && last !== undefined && other.inputScripts.includes(last.script);
  const paid = hasChange ? own.payouts.slice(0, -1) : own.payouts;
  if (!paid.every((payout, i) => isSamePayout(payout, other.payouts[i]))) return false;
  const rest = other.payouts.slice(paid.length);
  return rest.length === 0 || (hasChange && rest.length === 1 && rest[0].script === last?.script);
}
