import { whenFreeAgain } from './spent-coin-refusals';
import type { SpendOutcome } from './spent-outpoints';

/**
 * Coins without a cat kept from the agent though the chain still lists them,
 * because a broadcast of this wallet spent them or may have. Without this fact an agent
 * would read a lack of money.
 */
export interface HeldCoins {
  sats: number;
  message: string;
}

/** The facts and their sentence, or null when no coin is held back. */
export function heldCoins(
  coins: readonly { value: number; outcome: SpendOutcome }[]
): HeldCoins | null {
  if (coins.length === 0) return null;
  return {
    sats: coins.reduce((sum, coin) => sum + coin.value, 0),
    message: coins.some(({ outcome }) => outcome === 'unclear')
      ? 'Some coins are held back, because an earlier transaction may have spent them. Try again in 10 minutes.'
      : `Some coins are held back, because an earlier transaction spent them. ${whenFreeAgain('the coins are')}`,
  };
}
