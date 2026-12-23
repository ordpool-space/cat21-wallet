import type { HeldAs } from '@shared/cat21/spent-outpoints';

/**
 * What a screen says when no choice of coins is enough: `text`, or, while coins are
 * left out because a transaction of this wallet holds them, that this is why.
 */
export function notEnoughText(held: HeldAs | null | undefined, text: string): string {
  switch (held) {
    case 'sent':
      return 'Some of your coins are used by a transaction that is still waiting for a block. Try again once it is confirmed.';
    case 'unclear':
      return 'Some of your coins may already be used by an earlier transaction. Try again in about 10 minutes.';
    case 'soon-free':
      return 'Some of your coins may already be used by an earlier transaction. Try again in about 2 minutes.';
    default:
      return text;
  }
}
