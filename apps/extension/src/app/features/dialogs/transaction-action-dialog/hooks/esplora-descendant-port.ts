import type { DescendantReadPort } from './cat21-rbf-descendants';

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Whether the network has the transaction in a block; rejects on an answer that does not say. */
export async function readIsConfirmed(bitcoinUrl: string, txid: string): Promise<boolean> {
  const status = await getJson(`${bitcoinUrl}/tx/${txid}/status`);
  if (typeof status === 'object' && status !== null && 'confirmed' in status) {
    if (typeof status.confirmed === 'boolean') return status.confirmed;
  }
  throw new Error(`tx ${txid}: unreadable status`);
}

/** The esplora reads of the walk against the network's bitcoin API. */
export function esploraDescendantPort(bitcoinUrl: string): DescendantReadPort {
  return {
    outspends: txids => getJson(`${bitcoinUrl}/txs/outspends?txids=${txids.join(',')}`),
    tx: txid => getJson(`${bitcoinUrl}/tx/${txid}`),
  };
}
