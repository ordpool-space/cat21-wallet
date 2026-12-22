/** An output of a transaction as `GET {bitcoinUrl}/tx/<txid>` lists it. */
export interface EsploraOutput {
  scriptpubkey: string;
  /** Absent for a script without an address form. */
  scriptpubkey_address?: string;
  value: number;
}

/**
 * What one bitcoin API answers for a transaction: its outputs, an HTTP status,
 * or `'offline'` for a request that reaches nobody. A transaction it does not
 * hold answers 404.
 */
export type EsploraAnswer = EsploraOutput[] | number | 'offline';

/**
 * A `fetch` that serves `/tx/<txid>` per bitcoin API the way Esplora does.
 * `answers` is read on every call, so a spec changes the network's answer
 * between two reads. `calls` lists what was asked, in order.
 */
export function esploraTxFetch(answers: Record<string, Record<string, EsploraAnswer>>) {
  const calls: string[] = [];
  function fetchTx(input: string | URL | Request): Promise<Response> {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    const [base, txid] = url.split('/tx/');
    const answer = answers[base]?.[txid];
    if (answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
    if (answer === undefined)
      return Promise.resolve(new Response('Transaction not found', { status: 404 }));
    if (typeof answer === 'number')
      return Promise.resolve(new Response('error', { status: answer }));
    return Promise.resolve(Response.json({ txid, version: 2, locktime: 0, vin: [], vout: answer }));
  }
  return { fetch: fetchTx, calls };
}
