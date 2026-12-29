/**
 * Whose coins a transaction spends: `home` alone, the addresses its amount is about; those of
 * others too; or ones of ours that are not at `home`, whose change the amount does not hold.
 */
export type SpentCoins = 'home' | 'with-others' | 'elsewhere';

/** What the page after sending names of a transaction. */
export interface SentAmounts {
  /** What leaves the wallet, or the policy of the request, the fee included. */
  total: bigint;
  /** What the total is made of, or `null` when the coins of others may have paid the fee. */
  parts: { sending: bigint; fee: bigint } | null;
}

interface SentAmountsArgs {
  /** What leaves the account, or the policy, with the transaction, net of what comes back. */
  sent: bigint;
  fee: bigint;
  /** Whether the value of every coin the transaction spends is known. */
  isFeeKnown: boolean;
  coins: SpentCoins;
}

/**
 * The amounts the page after sending can name for sure, or `null` when there is none: as much
 * comes back as is spent, or more, a value is not known, or a coin of ours is spent that is not
 * at `home`.
 */
export function sentAmounts({ sent, fee, isFeeKnown, coins }: SentAmountsArgs): SentAmounts | null {
  if (!isFeeKnown || coins === 'elsewhere' || sent <= 0n) return null;
  return { total: sent, parts: coins === 'home' ? { sending: sent - fee, fee } : null };
}
