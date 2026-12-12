interface FundingCoin {
  txid: string;
  vout: number;
  value: number;
}

/**
 * The coin set as a stable string (outpoints and values, sorted), so a query
 * keyed on it re-runs exactly when the set changes.
 */
export function fundingSetKey(coins: readonly FundingCoin[]): string {
  return coins
    .map(coin => `${coin.txid}:${coin.vout}:${coin.value}`)
    .sort()
    .join(',');
}
