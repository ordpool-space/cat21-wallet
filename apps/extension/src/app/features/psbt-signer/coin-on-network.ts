import { bytesToHex } from '@noble/hashes/utils';
import { z } from 'zod';

import { getAddressFromOutScript, getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';

import type { ApprovedCoin, CoinOnNetwork, SigningNetwork, SpentCoin } from './psbt-signing.types';

export const coinOnNetworkCopy = {
  reading: 'Checking this coin on the network…',
  notFound: 'This coin was not found on the network.',
  readFailed: 'This coin could not be checked on the network.',
  mismatch: 'This request describes a coin differently from the network, so nothing was signed.',
  notOnTestNetwork: (network: string) =>
    `This request is for ${network}, but a coin in it could not be found there, so nothing was signed.`,
  notApproved: 'A coin in this request was not shown for approval, so nothing was signed.',
  changedSinceShown:
    'A coin in this request could no longer be checked on the network, so nothing was signed. Please try again.',
};

const readTimeoutMs = 15_000;
const parallelReads = 4;

const transactionSchema = z
  .object({
    txid: z.string(),
    vout: z.array(
      z
        .object({
          scriptpubkey: z.string(),
          scriptpubkey_address: z.string().nullish(),
          value: z.number(),
        })
        .passthrough()
    ),
  })
  .passthrough();

type TransactionRead =
  | { state: 'read'; transaction: z.infer<typeof transactionSchema> }
  | { state: 'not-found' }
  | { state: 'read-failed'; reason: string };

function readFailed(reason: string): { state: 'read-failed'; reason: string } {
  return { state: 'read-failed', reason };
}

/** `GET {bitcoinUrl}/tx/<txid>`; a 404 is "not found", every other failure a failed read. */
async function readTransaction(bitcoinUrl: string, txid: string): Promise<TransactionRead> {
  try {
    const response = await fetch(`${bitcoinUrl.replace(/\/+$/u, '')}/tx/${txid}`, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(readTimeoutMs),
    });
    if (response.status === 404) return { state: 'not-found' };
    if (!response.ok) return readFailed(`HTTP ${response.status}`);
    const answer = transactionSchema.safeParse(await response.json());
    if (!answer.success) return readFailed('The answer is not a transaction.');
    if (answer.data.txid !== txid) return readFailed('The answer is another transaction.');
    return { state: 'read', transaction: answer.data };
  } catch (error) {
    return readFailed(error instanceof Error ? error.message : 'The network did not answer.');
  }
}

function mismatch(reason: string): CoinOnNetwork {
  return { state: 'mismatch', reason };
}

/**
 * The coin as the PSBT gives it against the network's answer: the same script,
 * the same amount, and an address in the network's own form. The address is
 * what tells two networks apart whose bitcoin API is the same host. A script
 * without an address form cannot be told apart and counts on mainnet only.
 */
function compareCoin(
  coin: SpentCoin,
  { vout }: z.infer<typeof transactionSchema>,
  network: SigningNetwork
): CoinOnNetwork {
  const output = vout[coin.vout];
  if (!output) return mismatch('The transaction has no such output.');
  if (output.scriptpubkey !== bytesToHex(coin.script)) return mismatch('The script differs.');
  if (BigInt(output.value) !== coin.amount) return mismatch('The amount differs.');
  const address = getAddressFromOutScript(
    coin.script,
    getBtcSignerLibNetworkConfigByMode(network.mode)
  );
  const answered = output.scriptpubkey_address ?? null;
  if (answered !== null && answered === address) return { state: 'found' };
  if (answered === null && !address && network.mode === 'mainnet') return { state: 'found' };
  return mismatch('The address is not of this network.');
}

/** Reads each coin from the network's own bitcoin API, one request per transaction. */
export async function readCoinsOnNetwork(
  coins: SpentCoin[],
  network: SigningNetwork
): Promise<Map<string, CoinOnNetwork>> {
  const txids = [...new Set(coins.map(coin => coin.txid))];
  const reads = new Map<string, TransactionRead>();
  async function readNext(): Promise<void> {
    const txid = txids.shift();
    if (txid === undefined) return;
    reads.set(txid, await readTransaction(network.bitcoinUrl, txid));
    return readNext();
  }
  await Promise.all(Array.from({ length: parallelReads }, readNext));
  return new Map(
    coins.map((coin): [string, CoinOnNetwork] => {
      const read = reads.get(coin.txid) ?? readFailed('The coin was not read.');
      return [
        coin.outpoint,
        read.state === 'read' ? compareCoin(coin, read.transaction, network) : read,
      ];
    })
  );
}

/**
 * Why a coin in this state is not signed on this network, or `null`. A test
 * network's coin has to be found there. On mainnet a missing coin may be the
 * output of a transaction not broadcast yet and a failed read says nothing
 * about the coin, so both can be signed, with the dialog saying which it is.
 */
export function refusalFor(coin: CoinOnNetwork, network: SigningNetwork): string | null {
  if (coin.state === 'found') return null;
  if (network.mode !== 'mainnet') return coinOnNetworkCopy.notOnTestNetwork(network.name);
  return coin.state === 'mismatch' ? coinOnNetworkCopy.mismatch : null;
}

/**
 * Throws unless every coin was approved and, read afresh, may be signed: found,
 * or in the very state the dialog showed for it.
 */
export async function assertCoinsApproved(
  coins: SpentCoin[],
  approved: ApprovedCoin[],
  network: SigningNetwork
): Promise<void> {
  const shown = new Map(approved.map(coin => [coin.outpoint, coin.shown]));
  if (coins.some(coin => !shown.has(coin.outpoint))) {
    throw new Error(coinOnNetworkCopy.notApproved);
  }
  for (const [outpoint, coin] of await readCoinsOnNetwork(coins, network)) {
    const refusal = refusalFor(coin, network);
    if (refusal) throw new Error(refusal);
    if (coin.state !== 'found' && coin.state !== shown.get(outpoint)) {
      throw new Error(coinOnNetworkCopy.changedSinceShown);
    }
  }
}

/** Throws unless the network has every coin as described: for coins the wallet picks itself. */
export async function assertCoinsFound(coins: SpentCoin[], network: SigningNetwork): Promise<void> {
  for (const coin of (await readCoinsOnNetwork(coins, network)).values()) {
    const refusal = refusalFor(coin, network);
    if (refusal) throw new Error(refusal);
    if (coin.state !== 'found') throw new Error(coinOnNetworkCopy.changedSinceShown);
  }
}
