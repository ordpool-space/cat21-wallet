import type { DescendantReadPort } from './cat21-rbf-descendants';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function getJson(url: string): Promise<unknown> {
  // The answer decides about a signature, so no cached one.
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/**
 * Whether the network has the transaction in a block. Rejects for one it does
 * not know: `/tx/:txid` answers 404 then, while `/tx/:txid/status` says
 * unconfirmed.
 */
export async function readIsConfirmed(bitcoinUrl: string, txid: string): Promise<boolean> {
  const tx = await getJson(`${bitcoinUrl}/tx/${txid}`);
  const status = isRecord(tx) ? tx.status : undefined;
  if (isRecord(status) && typeof status.confirmed === 'boolean') return status.confirmed;
  throw new Error(`tx ${txid}: unreadable status`);
}

/** The esplora reads of the walk against the network's bitcoin API. */
export function esploraDescendantPort(bitcoinUrl: string): DescendantReadPort {
  return {
    outspends: txids => getJson(`${bitcoinUrl}/txs/outspends?txids=${txids.join(',')}`),
    tx: txid => getJson(`${bitcoinUrl}/tx/${txid}`),
  };
}
