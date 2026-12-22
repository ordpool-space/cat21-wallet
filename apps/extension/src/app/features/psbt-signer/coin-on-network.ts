import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { z } from 'zod';

import { getAddressFromOutScript, getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';

import type {
  ApprovedCoin,
  CoinOnNetwork,
  InputOnNetwork,
  PsbtSigningPlan,
  SigningNetwork,
  SpentCoin,
} from './psbt-signing.types';

export const coinOnNetworkCopy = {
  reading: 'Checking this coin on the network…',
  notFound: 'This coin was not found on the network.',
  readFailed:
    'The coins in this request could not be checked, so nothing was signed. Try again in a moment.',
  readFailedAfterConfirm:
    'The coins in this request could not be checked, so nothing was signed. Start the request again from the site.',
  mismatch:
    'This request describes a coin differently than the network does, so nothing was signed.',
  feeReading: 'Checking the coins of this transaction on the network…',
  feeUnknown:
    'The fee could not be checked, because this transaction spends a coin that the network does not know yet.',
  notOnTestNetwork: (network: string) =>
    `This request is for ${network}, but a coin in it could not be found there, so nothing was signed.`,
  notApproved: 'A coin in this request was not shown for approval, so nothing was signed.',
  changedSinceShown:
    'A coin in this request could no longer be checked on the network, so nothing was signed. Start the request again from the site.',
  pickedCoinUnknown:
    'The network does not know a coin this transaction would spend, so nothing was signed.',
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
          value: z.number().int().nonnegative(),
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
 * this wallet has no address form for (a bare public key, a pay-to-anchor)
 * cannot be told apart and counts on mainnet only.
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
  const isOfThisNetwork = address
    ? output.scriptpubkey_address === address
    : network.mode === 'mainnet';
  if (isOfThisNetwork) {
    return {
      state: 'found',
      script: hexToBytes(output.scriptpubkey),
      value: BigInt(output.value),
    };
  }
  return mismatch('The address is not of this network.');
}

/** An answer that cannot be compared is no answer: the coin counts as not read. */
function compareSafely(...args: Parameters<typeof compareCoin>): CoinOnNetwork {
  try {
    return compareCoin(...args);
  } catch (error) {
    return readFailed(error instanceof Error ? error.message : 'The answer cannot be compared.');
  }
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
        read.state === 'read' ? compareSafely(coin, read.transaction, network) : read,
      ];
    })
  );
}

/**
 * Why a request that spends a coin in this state is refused, or `null`. Every
 * input has to match the network, whoever signs it. A missing coin may be the
 * output of a transaction not broadcast yet; one of the wallet's own has to
 * exist on a test network, because a signature does not say which network it is
 * for.
 */
function refusalFor(
  coin: CoinOnNetwork,
  network: SigningNetwork,
  { isOurs }: { isOurs: boolean }
): string | null {
  if (coin.state === 'mismatch') return coinOnNetworkCopy.mismatch;
  if (coin.state === 'read-failed') return coinOnNetworkCopy.readFailed;
  if (coin.state === 'not-found' && isOurs && network.mode !== 'mainnet') {
    return coinOnNetworkCopy.notOnTestNetwork(network.name);
  }
  return null;
}

/**
 * Every input of a request with its coin as the network answered it, in the
 * order of the transaction, or `null` while a coin has no usable answer: it is
 * still read, could not be read, or differs from the PSBT.
 */
export function inputsOnNetwork(
  { coins }: PsbtSigningPlan,
  coinOf: (outpoint: string) => CoinOnNetwork | undefined
): InputOnNetwork[] | null {
  const inputs = coins.flatMap(({ outpoint }, index): InputOnNetwork[] => {
    const read = coinOf(outpoint);
    if (read?.state === 'not-found') return [{ index, outpoint, coin: 'unknown' }];
    if (read?.state !== 'found') return [];
    return [{ index, outpoint, coin: { script: read.script, value: read.value } }];
  });
  return inputs.length === coins.length ? inputs : null;
}

/**
 * Why a request is refused after its coins were read, or `null`. A failed read
 * is the reason only when no coin gives a lasting one, because reading again
 * would not lift that.
 */
export function refusalAfterRead(
  { coins, ownInputs, targets }: PsbtSigningPlan,
  coinOf: (outpoint: string) => CoinOnNetwork | undefined,
  network: SigningNetwork
): string | null {
  const ours = new Set([...ownInputs, ...targets.map(({ position }) => position)]);
  const refusals = coins.flatMap(({ outpoint }, position) => {
    const coin = coinOf(outpoint);
    return (coin && refusalFor(coin, network, { isOurs: ours.has(position) })) ?? [];
  });
  return refusals.find(refusal => refusal !== coinOnNetworkCopy.readFailed) ?? refusals[0] ?? null;
}

/** The page after Confirm has no Retry, so a failed read names the way that is left. */
function sentenceAfterConfirm(refusal: string): string {
  return refusal === coinOnNetworkCopy.readFailed
    ? coinOnNetworkCopy.readFailedAfterConfirm
    : refusal;
}

/**
 * Throws unless every coin of the request was on screen and, read afresh, does
 * not refuse it: found, or in the very state the dialog showed for it.
 */
export async function assertCoinsApproved(
  plan: PsbtSigningPlan,
  approved: ApprovedCoin[],
  network: SigningNetwork
): Promise<void> {
  const shown = new Map(approved.map(coin => [coin.outpoint, coin.shown]));
  if (plan.coins.some(coin => !shown.has(coin.outpoint))) {
    throw new Error(coinOnNetworkCopy.notApproved);
  }
  const read = await readCoinsOnNetwork(plan.coins, network);
  const refusal = refusalAfterRead(plan, outpoint => read.get(outpoint), network);
  if (refusal) throw new Error(sentenceAfterConfirm(refusal));
  for (const [outpoint, coin] of read) {
    if (coin.state !== 'found' && coin.state !== shown.get(outpoint)) {
      throw new Error(coinOnNetworkCopy.changedSinceShown);
    }
  }
}

/** Throws unless the network has every coin as described: for coins the wallet picks itself. */
export async function assertCoinsFound(coins: SpentCoin[], network: SigningNetwork): Promise<void> {
  for (const coin of (await readCoinsOnNetwork(coins, network)).values()) {
    const refusal = refusalFor(coin, network, { isOurs: true });
    if (refusal) throw new Error(sentenceAfterConfirm(refusal));
    if (coin.state !== 'found') throw new Error(coinOnNetworkCopy.pickedCoinUnknown);
  }
}
