import type { HeldAs } from './spent-outpoints';

/** Why the agent may not spend a coin: a broadcast of this wallet used it, or may have, or nobody can tell. */
export type SpentCoinRefusal =
  | 'coin-already-spent'
  | 'coin-maybe-spent'
  | 'coin-free-soon'
  | 'spent-coins-unreadable';

/** The refusal for a coin, by how it is held. */
export function refusalOf(held: HeldAs): Exclude<SpentCoinRefusal, 'spent-coins-unreadable'> {
  if (held === 'sent') return 'coin-already-spent';
  return held === 'unclear' ? 'coin-maybe-spent' : 'coin-free-soon';
}

/**
 * How long an "unconfirmed" outspend answer stands. An hour is about six blocks:
 * most transactions are confirmed by then and never asked for again. Each ask is
 * a request an agent's call waits for, and a coin whose transaction was dropped,
 * which is rare, is only free an hour later than it could be. The refusals name
 * this time (`whenFreeAgain`).
 */
export const UNCONFIRMED_ASK_MS = 60 * 60_000;

/** When a coin whose spending transaction went out can pay again. */
function whenFreeAgain(): string {
  const hours = UNCONFIRMED_ASK_MS / 3_600_000;
  const time = hours === 1 ? 'an hour' : `${hours} hours`;
  return `Try again once that transaction has confirmed. If it was dropped, the coin is free again within about ${time}.`;
}

/** `<code>: <sentence>`, as an agent reads the refusal. */
export function spentCoinText(refusal: SpentCoinRefusal): string {
  if (refusal === 'spent-coins-unreadable') {
    return `${refusal}: The wallet could not check which coins are already spent, so nothing was signed.`;
  }
  const next =
    refusal === 'coin-already-spent'
      ? whenFreeAgain()
      : `It is not certain that the earlier transaction was sent. Try again in ${refusal === 'coin-free-soon' ? 2 : 10} minutes.`;
  return `${refusal}: This coin was already used in an earlier transaction of this wallet, so nothing was signed. ${next}`;
}
