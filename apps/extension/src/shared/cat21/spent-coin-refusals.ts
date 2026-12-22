import type { SpendOutcome } from './spent-outpoints';

const REFUSALS = ['coin-already-spent', 'coin-maybe-spent', 'spent-coins-unreadable'] as const;

/** Why the agent may not spend a coin: a broadcast of this wallet used it, or may have, or nobody can tell. */
export type SpentCoinRefusal = (typeof REFUSALS)[number];

/** The refusal for a coin, by what became of the broadcast that used it. */
export function refusalOf(outcome: SpendOutcome): SpentCoinRefusal {
  return outcome === 'sent' ? 'coin-already-spent' : 'coin-maybe-spent';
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
      ? 'Try again once that transaction has confirmed.'
      : 'It is not certain that the earlier transaction was sent. Try again in 10 minutes.';
  return `${refusal}: This coin was already used in an earlier transaction of this wallet, so nothing was ${stopped}. ${next}`;
}

/** `reason` with its sentence when it is one of the refusals, any other text as it is. */
export function withSpentCoinText(reason: string, stopped: 'signed' | 'sent'): string {
  const refusal = REFUSALS.find(code => code === reason);
  return refusal ? spentCoinText(refusal, stopped) : reason;
}
