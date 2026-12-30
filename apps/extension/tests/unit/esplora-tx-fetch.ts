import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { RawOldTx, RawTx } from '@scure/btc-signer/script';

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

interface EsploraInput {
  txid: string;
  vout: number;
  scriptsig: string;
  sequence: number;
}
/** What of a transaction its txid is the hash of, next to its outputs. */
interface TransactionBody {
  version: number;
  locktime: number;
  vin: EsploraInput[];
}
/** The bodies of the transactions a spec made, by txid, and the names it gave them. */
const bodies = new Map<string, TransactionBody>();
const names = new Map<string, string>();
const txids = new Map<string, string>();

/** The outputs up to the last one a spec named, with an empty one for each it did not. */
function everyOutput(outputs: EsploraOutput[]): EsploraOutput[] {
  return Array.from(
    { length: outputs.length },
    (_, vout) => outputs[vout] ?? { scriptpubkey: '', value: 0 }
  );
}

/** A transaction with the fields electrs lists (`TransactionValue`, `src/rest.rs`). */
export function esploraTransaction(txid: string, vout: EsploraOutput[]) {
  const body = bodies.get(txid) ?? { version: 2, locktime: 0, vin: [] };
  return {
    txid,
    ...body,
    vout: everyOutput(vout).map(output => ({
      scriptpubkey_asm: '',
      scriptpubkey_type: 'unknown',
      ...output,
    })),
    size: 0,
    weight: 0,
    sigops: 0,
    fee: 0,
    status: { confirmed: false },
  };
}

/** Lists a transaction that exists, so that an answer about it has its body. */
export function listTransaction(raw: Uint8Array): string {
  const { inputs, lockTime, outputs, version } = RawTx.decode(raw);
  const signed = RawOldTx.encode({ inputs, lockTime, outputs, version });
  const txid = bytesToHex(sha256(sha256(signed)).reverse());
  bodies.set(txid, {
    version,
    locktime: lockTime,
    vin: inputs.map(input => ({
      txid: bytesToHex(input.txid),
      vout: input.index,
      scriptsig: bytesToHex(input.finalScriptSig),
      sequence: input.sequence,
    })),
  });
  return txid;
}

/**
 * The txid of a transaction with exactly these outputs. `name`, 64 hex digits,
 * is what a spec calls it: an answer under that name is the answer about it.
 */
export function sentTransaction(name: string, outputs: EsploraOutput[]): string {
  const txid = listTransaction(
    RawOldTx.encode({
      version: 2,
      inputs: [
        {
          txid: hexToBytes(name),
          index: 0,
          finalScriptSig: new Uint8Array(),
          sequence: 0xffffffff,
        },
      ],
      outputs: everyOutput(outputs).map(({ scriptpubkey, value }) => ({
        script: hexToBytes(scriptpubkey),
        amount: BigInt(value),
      })),
      lockTime: 0,
    })
  );
  names.set(txid, name);
  txids.set(name, txid);
  return txid;
}

/** What a spec calls the transaction with this txid, or the txid itself. */
export function nameOfTx(txid: string): string {
  return names.get(txid) ?? txid;
}

/** Whether a transaction with this txid was made or listed here. */
export function isListed(txid: string): boolean {
  return bodies.has(txid);
}

/** The txid of the transaction a spec last made under this name. */
export function txidNamed(name: string): string {
  const txid = txids.get(name);
  if (!txid) throw new Error(`No transaction is called ${name}`);
  return txid;
}

/** What rbitcoin answers for a transaction it does not hold (`rbitcoin-esplora/src/server.rs`). */
export const esploraNotFound = {
  status: 404,
  contentType: 'text/plain; charset=utf-8',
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
    const answer = answers[base]?.[names.get(txid) ?? txid] ?? answers[base]?.[txid];
    if (answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
    if (answer === undefined) return Promise.resolve(esploraNotFoundResponse());
    if (typeof answer === 'number')
      return Promise.resolve(new Response('error', { status: answer }));
    return Promise.resolve(Response.json(esploraTransaction(txid, answer)));
  }
  return { fetch: fetchTx, calls };
}
