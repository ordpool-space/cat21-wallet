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

/** A transaction with the fields electrs lists (`TransactionValue`, `src/rest.rs`). */
export function esploraTransaction(txid: string, vout: EsploraOutput[]) {
  return {
    txid,
    version: 2,
    locktime: 0,
    vin: [],
    vout: vout.map(output => ({ scriptpubkey_asm: '', scriptpubkey_type: 'unknown', ...output })),
    size: 0,
    weight: 0,
    sigops: 0,
    fee: 0,
    status: { confirmed: false },
  };
}

/** What electrs answers for a transaction it does not hold (`src/rest.rs`). */
export const esploraNotFound = {
  status: 404,
  contentType: 'text/plain',
  body: 'Transaction not found',
};

export function esploraNotFoundResponse() {
  const { status, contentType, body } = esploraNotFound;
  return new Response(body, { status, headers: { 'content-type': contentType } });
}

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
    if (answer === undefined) return Promise.resolve(esploraNotFoundResponse());
    if (typeof answer === 'number')
      return Promise.resolve(new Response('error', { status: answer }));
    return Promise.resolve(Response.json(esploraTransaction(txid, answer)));
  }
  return { fetch: fetchTx, calls };
}
