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

/** What became of the transaction that holds coins of this wallet, in one sentence. */
export function heldCoinsText(held: HeldAs): string {
  return held === 'sent'
    ? 'Some of your coins are used by a transaction that is still waiting for a block.'
    : 'Some of your coins may already be used by an earlier transaction.';
}

/** Why the agent does not count coins the network has freed, in one sentence. */
export const FREED_COINS_TEXT =
  'Some of your coins were signed for an earlier transaction, so only the person can use them.';

/** What a person reads before sending with a coin of an earlier transaction, or signing it for a site. */
export const SIGNED_BEFORE =
  'This wallet already signed another transaction with this coin. Only one of the two can go through.';

/**
 * Why the agent leaves a coin alone that the network has freed: an earlier transaction can still
 * spend it, and whether to use it all the same is for the person to say.
 */
export const LEFT_TO_THE_PERSON =
  'coin-signed-before: This wallet already signed another transaction with this coin, so nothing was signed. Only the person can use the coin again, in the wallet.';

/**
 * How long an "unconfirmed" outspend answer stands. An hour is about six blocks:
 * most transactions are confirmed by then and never asked for again. Each ask is
 * a request an agent's call waits for, and a coin whose transaction was dropped,
 * which is rare, is only free an hour later than it could be. No refusal names a time
 * for that: it also depends on when somebody tries again.
 */
export const UNCONFIRMED_ASK_MS = 60 * 60_000;

/** `<code>: <sentence>`, as an agent reads the refusal. */
export function spentCoinText(refusal: SpentCoinRefusal): string {
  if (refusal === 'spent-coins-unreadable') {
    return `${refusal}: The wallet could not check which coins are already spent, so nothing was signed. Try again in a moment.`;
  }
  const next =
    refusal === 'coin-already-spent'
      ? 'Try again once that transaction has confirmed. If the network dropped it, the coin becomes free again after the wallet has checked it twice.'
      : `It is not certain that the earlier transaction was sent. Try again in ${refusal === 'coin-free-soon' ? 2 : 10} minutes.`;
  return `${refusal}: This coin was already used in an earlier transaction of this wallet, so nothing was signed. ${next}`;
}
