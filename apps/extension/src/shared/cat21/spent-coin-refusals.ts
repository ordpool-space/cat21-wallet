import type { SpendOutcome } from './spent-outpoints';

const REFUSALS = ['coin-already-spent', 'coin-maybe-spent', 'spent-coins-unreadable'] as const;

/** Why the agent may not spend a coin: a broadcast of this wallet used it, or may have, or nobody can tell. */
export type SpentCoinRefusal = (typeof REFUSALS)[number];

/** The refusal `reason` is, or undefined for any other text. */
export function spentCoinRefusalIn(reason: string): SpentCoinRefusal | undefined {
  return REFUSALS.find(code => code === reason);
}

/** The refusal for a coin, by what became of the broadcast that used it. */
export function refusalOf(outcome: SpendOutcome): SpentCoinRefusal {
  return outcome === 'sent' ? 'coin-already-spent' : 'coin-maybe-spent';
}

/**
 * How long an "unconfirmed" outspend answer stands. An hour is about six blocks:
 * most transactions are confirmed by then and never asked for again. Each ask is
 * a request an agent's call waits for, and a coin whose transaction was dropped,
 * which is rare, is only free an hour later than it could be. The refusals name
 * this time (`whenFreeAgain`).
 */
export const UNCONFIRMED_ASK_MS = 60 * 60_000;

/** When a coin whose spending transaction went out can pay again: `who` is "the coin is" or "the coins are". */
export function whenFreeAgain(who: 'the coin is' | 'the coins are'): string {
  const hours = UNCONFIRMED_ASK_MS / 3_600_000;
  const time = hours === 1 ? 'an hour' : `${hours} hours`;
  return `Try again once that transaction has confirmed. If it was dropped, ${who} free again within about ${time}.`;
}

/**
 * `<code>: <sentence>`, as an agent reads the refusal. `stopped` is what did
 * not happen: nothing was signed, or it was signed and not sent.
 */
export function spentCoinText(refusal: SpentCoinRefusal, stopped: 'signed' | 'sent'): string {
  if (refusal === 'spent-coins-unreadable') {
    return `${refusal}: The wallet could not check which coins are already spent, so nothing was ${stopped}.`;
  }
  const next =
    refusal === 'coin-already-spent'
      ? whenFreeAgain('the coin is')
      : 'It is not certain that the earlier transaction was sent. Try again in 10 minutes.';
  return `${refusal}: This coin was already used in an earlier transaction of this wallet, so nothing was ${stopped}. ${next}`;
}

/** `reason` with its sentence when it is one of the refusals, any other text as it is. */
export function withSpentCoinText(reason: string, stopped: 'signed' | 'sent'): string {
  const refusal = spentCoinRefusalIn(reason);
  return refusal ? spentCoinText(refusal, stopped) : reason;
}
