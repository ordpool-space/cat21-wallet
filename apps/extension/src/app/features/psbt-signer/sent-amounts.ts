/** What the page after sending names of a transaction. */
export interface SentAmounts {
  /** What leaves the wallet, the fee included. */
  total: bigint;
  /** What the total is made of, or `null` when the coins of others may have paid the fee. */
  parts: { sending: bigint; fee: bigint } | null;
}

interface SentAmountsArgs {
  /** What leaves the wallet with the transaction, net of what comes back to the account. */
  sent: bigint;
  fee: bigint;
  /** Whether the value of every coin the transaction spends is known. */
  isFeeKnown: boolean;
  /** Whether the transaction spends no coin but ours. */
  isEveryCoinOurs: boolean;
}

/**
 * The amounts the page after sending can name for sure, or `null` when there is none: as much
 * comes back as is spent, or more, or a value is not known.
 */
export function sentAmounts({
  sent,
  fee,
  isFeeKnown,
  isEveryCoinOurs,
}: SentAmountsArgs): SentAmounts | null {
  if (!isFeeKnown || sent <= 0n) return null;
  return { total: sent, parts: isEveryCoinOurs ? { sending: sent - fee, fee } : null };
}
