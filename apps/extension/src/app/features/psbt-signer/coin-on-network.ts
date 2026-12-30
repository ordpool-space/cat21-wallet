import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { z } from 'zod';

import { getAddressFromOutScript, getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';

import { type ParentTransaction, txidOf } from './parent-transaction';
import type {
  ApprovedCoin,
  CoinOnNetwork,
  InputOnNetwork,
  PsbtSigningPlan,
  SigningNetwork,
  SpentCoin,
} from './psbt-signing.types';
import { FeeKnownError } from './signature-not-given';

export const coinOnNetworkCopy = {
  reading: 'Checking this coin on the network…',
  notFound: 'This coin was not found on the network.',
  notChecked: 'This coin could not be checked just now.',
  readFailed:
    'The coins in this request could not be checked just now, so nothing was signed. Try again in a moment.',
  readFailedAfterConfirm:
    'The coins in this request could not be checked just now, so nothing was signed. Start the request again from the site.',
  notProven:
    'This request spends a coin that the network does not know yet, and does not prove what it holds, so nothing was signed. If the coin was sent just now, try again in a moment.',
  mismatch:
    'This request describes a coin differently than the network does, so nothing was signed.',
  feeReading: 'Checking the coins of this transaction on the network…',
  feeUnknown:
    'The fee could not be checked, because this transaction spends a coin that the network does not know yet.',
  feeNotChecked:
    'The fee could not be checked, because a coin of this transaction could not be checked just now.',
  notOnTestNetwork: (network: string) =>
    `This request is for ${network}, but a coin in it could not be found there, so nothing was signed.`,
  notApproved: 'A coin in this request was not shown for approval, so nothing was signed.',
  changedSinceShown:
    'A coin in this request could no longer be checked on the network, so nothing was signed. Start the request again from the site.',
  feeKnownAfterConfirm:
    'The fee of this request is known now, and you have not seen it yet, so nothing was signed. Start the request again from the site.',
  paysTooMuch: 'This request pays out more than its coins hold, so nothing was signed.',
  pickedCoinUnknown:
    'The network does not know a coin this transaction would spend, so nothing was signed.',
};

const readTimeoutMs = 15_000;
const parallelReads = 4;
/**
 * From Confirm to the signature when the fee could not be checked, all reads together; else
 * for the question whether the coins are spent.
 */
export const signingWaitMs = 15_000;
/** The part of it for the read of the dialog; the signer reads the coins again in the rest. */
export const dialogReadMs = 10_000;

const transactionSchema = z
  .object({
    txid: z.string(),
    version: z.number().int(),
    locktime: z.number().int().nonnegative(),
    vin: z.array(
      z
        .object({
          txid: z.string(),
          vout: z.number().int().nonnegative(),
          scriptsig: z.string().nullish(),
          sequence: z.number().int().nonnegative(),
        })
        .passthrough()
    ),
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

type ListedTransaction = z.infer<typeof transactionSchema>;

type TransactionRead =
  | { state: 'read'; transaction: ListedTransaction; parent: ParentTransaction }
  | { state: 'not-found' }
  | { state: 'read-failed'; reason: string };

function readFailed(reason: string): { state: 'read-failed'; reason: string } {
  return { state: 'read-failed', reason };
}

/** The transaction an answer lists, as the bytes its txid is the hash of. */
function parentOf({ locktime, version, vin, vout }: ListedTransaction): ParentTransaction {
  return {
    // Four bytes on the chain, which a server lists with or without a sign.
    version: version | 0,
    inputs: vin.map(input => ({
      txid: hexToBytes(input.txid),
      index: input.vout,
      finalScriptSig: hexToBytes(input.scriptsig ?? ''),
      sequence: input.sequence,
    })),
    outputs: vout.map(({ scriptpubkey, value }) => ({
      amount: BigInt(value),
      script: hexToBytes(scriptpubkey),
    })),
    lockTime: locktime,
  };
}

/**
 * `GET {bitcoinUrl}/tx/<txid>`; a 404 is "not found", every other failure a
 * failed read. The txid is worked out from the answer, so the server is not
 * believed for the script or the amount of an output.
 */
async function readTransaction(
  bitcoinUrl: string,
  txid: string,
  ended?: AbortSignal
): Promise<TransactionRead> {
  const limit = AbortSignal.timeout(readTimeoutMs);
  try {
    const response = await fetch(`${bitcoinUrl.replace(/\/+$/u, '')}/tx/${txid}`, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ended ? AbortSignal.any([limit, ended]) : limit,
    });
    if (response.status === 404) return { state: 'not-found' };
    if (!response.ok) return readFailed(`HTTP ${response.status}`);
    const answer = transactionSchema.safeParse(await response.json());
    if (!answer.success) return readFailed('The answer is not a transaction.');
    const parent = parentOf(answer.data);
    if (txidOf(parent) !== txid) return readFailed('The answer is another transaction.');
    return { state: 'read', transaction: answer.data, parent };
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
  { parent, transaction: { vout } }: Extract<TransactionRead, { state: 'read' }>,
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
      parent,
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

/**
 * Reads each coin from the network's own bitcoin API, one request per
 * transaction. `ended` stops the read: what has no answer by then is a failed
 * read, and every answer that came counts.
 */
export async function readCoinsOnNetwork(
  coins: SpentCoin[],
  network: SigningNetwork,
  ended?: AbortSignal
): Promise<Map<string, CoinOnNetwork>> {
  const txids = [...new Set(coins.map(coin => coin.txid))];
  const reads = new Map<string, TransactionRead>();
  async function readNext(): Promise<void> {
    const txid = txids.shift();
    if (txid === undefined || ended?.aborted) return;
    reads.set(txid, await readTransaction(network.bitcoinUrl, txid, ended));
    return readNext();
  }
  await Promise.all(Array.from({ length: parallelReads }, readNext));
  return new Map(
    coins.map((coin): [string, CoinOnNetwork] => {
      const read = reads.get(coin.txid) ?? readFailed('The coin was not read.');
      return [coin.outpoint, read.state === 'read' ? compareSafely(coin, read, network) : read];
    })
  );
}

const answersFirst = { found: 0, mismatch: 0, 'not-found': 1, 'read-failed': 2 };

/**
 * The coins in the order to read them again: those that had an answer first, so
 * that a server that says nothing about the others does not hold them up.
 */
export function answeredFirst(
  coins: SpentCoin[],
  stateOf: (outpoint: string) => CoinOnNetwork['state'] | undefined
): SpentCoin[] {
  function rankOf({ outpoint }: SpentCoin) {
    return answersFirst[stateOf(outpoint) ?? 'read-failed'];
  }
  return [...coins].sort((a, b) => rankOf(a) - rankOf(b));
}

interface CoinStanding {
  isOurs: boolean;
  /** The request proves owner and amount itself, or its signatures are invalid for any other. */
  isCertain: boolean;
}

/**
 * Why a request that spends a coin in this state is refused, or `null`. Every
 * input has to match the network, whoever signs it, and a coin the network does
 * not have or did not answer for has to be certain without it. One of the
 * wallet's own has to exist on a test network, because a signature does not say
 * which network it is for.
 */
function refusalFor(
  coin: CoinOnNetwork,
  network: SigningNetwork,
  { isOurs, isCertain }: CoinStanding
): string | null {
  if (coin.state === 'found') return null;
  if (coin.state === 'mismatch') return coinOnNetworkCopy.mismatch;
  const hasToExist = isOurs && network.mode !== 'mainnet';
  if (isCertain && !hasToExist) return null;
  if (coin.state === 'read-failed') return coinOnNetworkCopy.readFailed;
  return hasToExist
    ? coinOnNetworkCopy.notOnTestNetwork(network.name)
    : coinOnNetworkCopy.notProven;
}

/** Whether another read of the coins can lift this refusal. */
export function mayReadAgain(refusal: string | null): boolean {
  return refusal === coinOnNetworkCopy.readFailed || refusal === coinOnNetworkCopy.notProven;
}

/**
 * Every input of a request with its coin as the network answered it, in the
 * order of the transaction, or `null` while one is still read or differs from the
 * PSBT.
 */
export function inputsOnNetwork(
  { coins }: PsbtSigningPlan,
  coinOf: (outpoint: string) => CoinOnNetwork | undefined
): InputOnNetwork[] | null {
  const inputs = coins.flatMap(({ outpoint }, index): InputOnNetwork[] => {
    const read = coinOf(outpoint);
    if (read?.state === 'not-found') return [{ index, outpoint, coin: 'unknown' }];
    if (read?.state === 'read-failed') return [{ index, outpoint, coin: 'not-checked' }];
    if (read?.state !== 'found') return [];
    return [{ index, outpoint, coin: { script: read.script, value: read.value } }];
  });
  return inputs.length === coins.length ? inputs : null;
}

/**
 * Why a request is refused after its coins were read, or `null`. One that
 * another read can lift is the reason only when no coin gives a lasting one.
 */
export function refusalAfterRead(
  { areCoinsFixed, coins, ownInputs, targets }: PsbtSigningPlan,
  coinOf: (outpoint: string) => CoinOnNetwork | undefined,
  network: SigningNetwork
): string | null {
  const ours = new Set([...ownInputs, ...targets.map(({ position }) => position)]);
  const refusals = coins.flatMap(({ isProven, outpoint }, position) => {
    const coin = coinOf(outpoint);
    const standing = { isOurs: ours.has(position), isCertain: isProven || areCoinsFixed };
    return (coin && refusalFor(coin, network, standing)) ?? [];
  });
  return refusals.find(refusal => !mayReadAgain(refusal)) ?? refusals[0] ?? null;
}

/** Whether every coin is there, or proven by the transaction the request carries: then the fee is known. */
export function isFeeKnownBy(
  coins: SpentCoin[],
  coinOf: (outpoint: string) => CoinOnNetwork | undefined
): boolean {
  return coins.every(({ isProven, outpoint }) => isProven || coinOf(outpoint)?.state === 'found');
}

/**
 * Why a request is refused whose outputs take more than its coins hold, or `null`. One signature
 * of ours that fixes every input is enough: no coin can be added to that transaction, so the
 * network never takes it. While the value of a coin is not known the request may still add up.
 */
export function refusalOfAmounts(
  { coins, targets }: PsbtSigningPlan,
  outputAmounts: readonly bigint[],
  coinOf: (outpoint: string) => CoinOnNetwork | undefined
): string | null {
  if (!isFeeKnownBy(coins, coinOf)) return null;
  if (!targets.some(({ scope }) => scope.inputs === 'every')) return null;
  const spent = coins.reduce((sum, { amount }) => sum + amount, 0n);
  const paid = outputAmounts.reduce((sum, amount) => sum + amount, 0n);
  return paid > spent ? coinOnNetworkCopy.paysTooMuch : null;
}

/** The page after Confirm has no button to read again, so these name the way that is left. */
function sentenceAfterConfirm(refusal: string): string {
  if (refusal === coinOnNetworkCopy.readFailed) return coinOnNetworkCopy.readFailedAfterConfirm;
  if (refusal === coinOnNetworkCopy.notProven) return coinOnNetworkCopy.changedSinceShown;
  return refusal;
}

/**
 * Throws unless every coin of the request was on screen and, read afresh, does
 * not refuse it. One the dialog showed as found has to be there still, and a fee
 * it showed as not checked has to be so still: a known one was not shown. A coin
 * the network contradicted before refuses, whatever is read now. Answers what was
 * read until `ended`, for the check of the finished signatures.
 */
export async function assertCoinsApproved(
  plan: PsbtSigningPlan,
  approved: ApprovedCoin[],
  network: SigningNetwork,
  ended?: AbortSignal
): Promise<ReadonlyMap<string, CoinOnNetwork>> {
  const shown = new Map(approved.map(coin => [coin.outpoint, coin.shown]));
  if (plan.coins.some(coin => !shown.has(coin.outpoint))) {
    throw new Error(coinOnNetworkCopy.notApproved);
  }
  if (approved.some(coin => coin.shown === 'mismatch')) throw new Error(coinOnNetworkCopy.mismatch);
  const inOrder = answeredFirst(plan.coins, outpoint => shown.get(outpoint));
  const read = await readCoinsOnNetwork(inOrder, network, ended);
  const refusal = refusalAfterRead(plan, outpoint => read.get(outpoint), network);
  if (refusal) throw new Error(sentenceAfterConfirm(refusal));
  for (const [outpoint, coin] of read) {
    if (coin.state !== 'found' && shown.get(outpoint) === 'found') {
      throw new Error(coinOnNetworkCopy.changedSinceShown);
    }
  }
  const wasFeeShown = plan.coins.every(
    ({ isProven, outpoint }) => isProven || shown.get(outpoint) === 'found'
  );
  if (!wasFeeShown && isFeeKnownBy(plan.coins, outpoint => read.get(outpoint))) {
    throw new FeeKnownError(coinOnNetworkCopy.feeKnownAfterConfirm);
  }
  return read;
}

/** Throws unless the network has every coin as described: for coins the wallet picks itself. */
export async function assertCoinsFound(coins: SpentCoin[], network: SigningNetwork): Promise<void> {
  for (const coin of (await readCoinsOnNetwork(coins, network)).values()) {
    if (coin.state === 'not-found' && network.mode === 'mainnet') {
      throw new Error(coinOnNetworkCopy.pickedCoinUnknown);
    }
    const refusal = refusalFor(coin, network, { isOurs: true, isCertain: false });
    if (refusal) throw new Error(sentenceAfterConfirm(refusal));
  }
}
