import type * as btc from '@scure/btc-signer';

import { type OriginalTransaction, readOriginal } from './original-transaction';

/**
 * Where the bytes of a waiting transaction come from: the wallet's own copy (`kept`), or
 * the network's server (`server`) when the wallet has none, for a transaction of an
 * earlier browser session or of the same wallet elsewhere.
 */
type OriginalSource = 'kept' | 'server';

export const originalRefusals = {
  'transaction-not-read':
    'The fee cannot be raised right now, because the transaction could not be read. Try again in a moment.',
  'transaction-differs':
    'The fee cannot be raised, because the server answered with a different transaction.',
};

export type OriginalRead =
  | { status: 'read'; original: OriginalTransaction; source: OriginalSource }
  | { status: 'refused'; reason: keyof typeof originalRefusals; message: string };

const READ_TIMEOUT_MS = 15_000;

/**
 * The most hex characters a transaction has that nodes relay: `MAX_STANDARD_TX_WEIGHT`,
 * 400,000 weight units (Bitcoin Core, policy/policy.h), and no byte weighs less than one.
 */
const MAX_TX_HEX = 800_000;

function refused(reason: keyof typeof originalRefusals): OriginalRead {
  return { status: 'refused', reason, message: originalRefusals[reason] };
}

/** `GET <bitcoinUrl>/tx/<txid>/hex`; ends with `signal`. */
export async function fetchTransactionHex(
  bitcoinUrl: string,
  txid: string,
  signal: AbortSignal
): Promise<string> {
  const response = await fetch(`${bitcoinUrl.replace(/\/+$/u, '')}/tx/${txid}/hex`, {
    // The answer decides about a signature, so no cached one.
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.text()).trim();
}

interface ReadOriginalDeps {
  txid: string;
  network: typeof btc.NETWORK;
  /** The wallet's own copy, or null when it has none; rejects when that is not known. */
  readKept(): Promise<string | null>;
  readFromServer(): Promise<string>;
}

/**
 * The bytes of the transaction with this txid, from whoever has them: only bytes that hash
 * to it count, whatever says so. The server is asked only when the wallet answered that it
 * has no copy.
 */
export async function readOriginalTransaction({
  txid,
  network,
  readKept,
  readFromServer,
}: ReadOriginalDeps): Promise<OriginalRead> {
  let source: OriginalSource = 'kept';
  let original: OriginalTransaction;
  try {
    let rawTx = await readKept();
    if (rawTx === null) {
      source = 'server';
      rawTx = await readFromServer();
    }
    if (rawTx.length > MAX_TX_HEX) return refused('transaction-not-read');
    original = readOriginal(rawTx, network);
  } catch {
    return refused('transaction-not-read');
  }
  if (original.txid === txid) return { status: 'read', original, source };
  return refused(source === 'server' ? 'transaction-differs' : 'transaction-not-read');
}
