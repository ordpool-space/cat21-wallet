import type { DescendantReadPort } from './cat21-rbf-descendants';

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** The esplora reads of the walk against the network's bitcoin API. */
export function esploraDescendantPort(bitcoinUrl: string): DescendantReadPort {
  return {
    outspends: txids => getJson(`${bitcoinUrl}/txs/outspends?txids=${txids.join(',')}`),
    tx: txid => getJson(`${bitcoinUrl}/tx/${txid}`),
  };
}
