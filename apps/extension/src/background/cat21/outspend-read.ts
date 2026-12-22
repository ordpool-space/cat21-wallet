/** How long one outspend read may take: an agent's call waits for it. */
const OUTSPEND_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Whether `outpoint` is unspent, asked now from the network's bitcoin API
 * (`GET /txs/outspends?txids=<txid>`: per txid, the spend of each output; `[]`
 * for a transaction it does not know). An answer without that output rejects:
 * it does not say the coin is unspent.
 */
export async function readIsUnspent(bitcoinUrl: string, outpoint: string): Promise<boolean> {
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
  return !spend.spent;
}
