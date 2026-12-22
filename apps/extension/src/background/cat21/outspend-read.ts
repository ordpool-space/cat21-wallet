/** How long one outspend read may take: an agent's call waits for it. */
const OUTSPEND_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** What the network says of a coin: nothing spends it, or a transaction does, in a block or not yet. */
export type CoinSpend = 'unspent' | 'unconfirmed' | 'confirmed';

/**
 * What became of `outpoint`, asked now from the network's bitcoin API
 * (`GET /txs/outspends?txids=<txid>`: per txid, the spend of each output with the
 * `status` of its transaction; 200 with `[]` for a transaction it does not know). An
 * answer without that output, `[]` or a list that ends before it, rejects: it
 * does not say the coin is unspent. `/tx/<txid>/outspend/<vout>` is no way
 * around that, it answers `spent: false` for an output that does not exist.
 */
export async function readCoinSpend(bitcoinUrl: string, outpoint: string): Promise<CoinSpend> {
  const [txid, vout] = outpoint.split(':');
  const response = await fetch(`${bitcoinUrl}/txs/outspends?txids=${txid}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(OUTSPEND_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`outspends: HTTP ${response.status}`);
  const answer: unknown = await response.json();
  const spends: unknown = Array.isArray(answer) && answer.length === 1 ? answer[0] : null;
  const spend: unknown = Array.isArray(spends) ? spends[Number(vout)] : null;
  if (!isRecord(spend) || typeof spend.spent !== 'boolean') {
    throw new Error('outspends: the answer does not name the output');
  }
  if (!spend.spent) return 'unspent';
  // Only a clear word makes the spend final.
  return isRecord(spend.status) && spend.status.confirmed === true ? 'confirmed' : 'unconfirmed';
}
