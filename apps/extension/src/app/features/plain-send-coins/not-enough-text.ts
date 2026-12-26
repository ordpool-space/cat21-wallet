import { heldCoinsText } from '@shared/cat21/spent-coin-refusals';
import type { HeldAs } from '@shared/cat21/spent-outpoints';

/**
 * What a screen says when no choice of coins is enough: `text`, or, while coins are
 * left out because a transaction of this wallet holds them, that this is why.
 */
export function notEnoughText(held: HeldAs | null | undefined, text: string): string {
  return held ? `${heldCoinsText(held)} ${tryAgainText(held)}` : text;
}

function tryAgainText(held: HeldAs): string {
  if (held === 'sent') return 'Try again once it is confirmed.';
  return `Try again in about ${held === 'unclear' ? 10 : 2} minutes.`;
}
