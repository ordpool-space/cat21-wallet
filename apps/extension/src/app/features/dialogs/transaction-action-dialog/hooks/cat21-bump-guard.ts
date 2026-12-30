import * as btc from '@scure/btc-signer';
import { type UtxoClassification, classificationVerdict } from 'ordpool-sdk/core';

import type { OwnedUtxo } from '@leather.io/models';

import type { OtherSpender } from '@app/features/plain-send-coins/classify-coin';
import { coinOutpoint } from '@app/features/plain-send-coins/plain-send-coins.model';
import type { CoinOnNetwork, SpentCoin } from '@app/features/psbt-signer/psbt-signing.types';

import {
  type ReplacementDescendants,
  replacementDescendantsMessage,
} from './cat21-rbf-descendants';
import {
  type OriginalInput,
  type OriginalTransaction,
  isSignedByThisWallet,
} from './original-transaction';
import { type OriginalRead, originalRefusals } from './read-original';

/**
 * Whether the fee of a pending transaction may be raised (HARD RULE #2).
 *
 * The transaction is read from its own bytes (`readOriginalTransaction`), and it counts
 * only when this wallet signed all of it: every input is a payment coin of the account,
 * worth what the hashed transaction it comes from says, with a signature of its key over
 * all inputs, recipients and amounts (`isSignedByThisWallet`).
 *
 * A replacement keeps the original's inputs and outputs and takes the higher
 * fee out of the change, so every sat behind the cut moves. That is harmless
 * only while the inputs carry nothing: a fee bump needs clean inputs. The
 * change must be the last output, and output 0 of an nLockTime 21 transaction
 * holds the cat it mints, whose size stays as minted.
 *
 * A replacement has another txid, so a transaction signed to spend the original
 * is void. A bump is refused while an unconfirmed transaction that must not be
 * lost spends from the original (`readEvictableDescendants`), and when an
 * output pays a script address that is none of the wallet's own
 * (`deriveOwnAddresses`): its spender may be signed already without being in
 * the mempool.
 */

const cannotBeRaised =
  'The fee of this transaction cannot be raised, because it could move or lose a cat, an inscription, a rune or a rare sat.';
const couldNotBeChecked =
  'The fee cannot be raised right now, because the coins of this transaction could not be checked. Try again in a moment.';
const notCheckableHere =
  'The fee of this transaction cannot be raised on this network, because its coins cannot be checked for cats and other assets here.';
const spendsUnconfirmedCoin =
  'The fee cannot be raised yet, because this transaction spends a coin that is still unconfirmed. Try again once that coin has confirmed.';
const hasConfirmed = 'The fee cannot be raised any more, because this transaction has confirmed.';
const wasReplaced =
  'The fee cannot be raised any more, because another transaction has replaced this one.';
const serverDoesNotKnowIt =
  'The fee cannot be raised right now, because the server does not know this transaction.';
const laterMayDepend =
  'The fee of this transaction cannot be raised, because a later transaction may depend on it.';
const signedOtherwise =
  'The fee of this transaction cannot be raised, because this wallet did not sign all of it in the usual way.';
const coinAnswersDiffer =
  'The fee cannot be raised, because the server gave two different answers about a coin of this transaction.';

/** An input of the replacement: the account's own coin with the key that signs it. */
export interface BumpInput {
  txid: string;
  vout: number;
  valueSats: number;
  script: Uint8Array;
  publicKey: Uint8Array;
  keyOrigin: string;
}

const refusalMessages = {
  ...originalRefusals,
  /** Not exactly one output at the payment address, not the last one, or the minted cat's. */
  'change-output': cannotBeRaised,
  /** An output that pays no address, which the replacement cannot repeat. */
  'output-without-address': cannotBeRaised,
  /** An input that is no coin of the payment addresses. */
  'input-not-known': cannotBeRaised,
  /** An input without a valid signature of the coin's key over the whole transaction. */
  'signed-otherwise': signedOtherwise,
  /** The transaction a coin comes from gives it another script or amount than the coin list. */
  'coin-answers-differ': coinAnswersDiffer,
  'input-carries-assets': cannotBeRaised,
  /** An output at a foreign address that is no plain public key hash. */
  'foreign-script-output': laterMayDepend,
  'coins-not-read': couldNotBeChecked,
  'input-not-checked': couldNotBeChecked,
  /** The wallet cannot name all of its addresses, so one of these may be its own. */
  'own-addresses-not-known': couldNotBeChecked,
  /** The transaction itself stands in a block. */
  confirmed: hasConfirmed,
  /** The server names another transaction as the spender of an input, waiting or in a block. */
  replaced: wasReplaced,
  /** The server names no transaction that spends an input. */
  'not-known-to-server': serverDoesNotKnowIt,
  /** An input the scan cannot answer for until its transaction is in a block. */
  'input-unconfirmed': spendsUnconfirmedCoin,
  /** The network has no content index. */
  'not-checkable-here': notCheckableHere,
};
type BumpRefusal = keyof typeof refusalMessages | 'spenders-blocked';

export type BumpCheck =
  | {
      status: 'allowed';
      /** What the replacement takes its recipients, amounts and locktime from. */
      original: OriginalTransaction;
      inputs: BumpInput[];
      /** What the original pays: its coins minus its outputs. */
      originalFeeSats: number;
      /** What the replacement evicts with the original, as read last. */
      evicted: Extract<ReplacementDescendants, { status: 'known' }>;
    }
  | { status: 'refused'; reason: BumpRefusal; message: string };

/** What is on an input of the pending transaction, or that the transaction no longer spends it. */
type ReplacedInputAnswer = UtxoClassification | OtherSpender;

/** The address, script, key and key origin the account derives for a coin. */
interface CoinPayer {
  address: string;
  script: Uint8Array;
  publicKey: Uint8Array;
  keyOrigin: string;
}

interface CheckBumpArgs {
  /** The transaction as its bytes were read, or why they were not. */
  read: OriginalRead;
  /** The account's payment address (0/0), where the wallet puts its change. */
  paymentAddress: string;
  /** Every address the wallet's own keys derive; null or a rejection when it cannot name them. */
  readOwnAddresses(): Promise<ReadonlySet<string> | null>;
  /** The network the output addresses are written for. */
  network: typeof btc.NETWORK;
  /** The unconfirmed transactions the bump evicts with the original, or why it may not, as of now. */
  readDescendants(original: OriginalTransaction): Promise<ReplacementDescendants>;
  /** The payment coins as the network has them now, those a pending transaction spends included. */
  readCoins(): Promise<OwnedUtxo[]>;
  /** Each coin as the transaction it comes from has it, by outpoint (`readCoinsOnNetwork`). */
  readParents(coins: SpentCoin[]): Promise<Map<string, CoinOnNetwork>>;
  /** Throws for a coin whose path belongs to no key of the account. */
  payerOf(coin: OwnedUtxo): CoinPayer;
  /** The content scan of one input of `tx`; null on a network without content indexes. */
  classify: ((outpoint: string) => Promise<ReplacedInputAnswer>) | null;
  /** Whether a transaction is in a block; asked only for an input the scan had no answer for. */
  isConfirmed(txid: string): Promise<boolean>;
}

function refused(reason: keyof typeof refusalMessages): BumpCheck {
  return { status: 'refused', reason, message: refusalMessages[reason] };
}

/** One output pays the payment address, it is the last, and it is not the minted cat's. */
function changePaysTheFee(
  { locktime, outputs }: OriginalTransaction,
  paymentAddress: string
): boolean {
  const paying = outputs.flatMap(({ address }, index) =>
    address === paymentAddress ? [index] : []
  );
  if (paying.length !== 1 || paying[0] !== outputs.length - 1) return false;
  return !(locktime === 21 && paying[0] === 0);
}

/** A public key hash address: its owner signs a spend once the txid is final. */
function paysPublicKeyHash(address: string, network: typeof btc.NETWORK): boolean {
  try {
    const { type } = btc.Address(network).decode(address);
    return type === 'wpkh' || type === 'pkh';
  } catch {
    return false;
  }
}

/**
 * The input as the account's own coin, or null: it is not in the coin set, no
 * key of the account is at its path, or that key has another address.
 */
function ownInput(
  input: OriginalInput,
  coins: Map<string, OwnedUtxo>,
  payerOf: CheckBumpArgs['payerOf']
): BumpInput | null {
  const coin = coins.get(coinOutpoint(input));
  if (!coin) return null;
  let payer: CoinPayer;
  try {
    payer = payerOf(coin);
  } catch {
    return null;
  }
  if (coin.address !== payer.address) return null;
  return {
    txid: input.txid,
    vout: input.vout,
    valueSats: coin.value,
    script: payer.script,
    publicKey: payer.publicKey,
    keyOrigin: payer.keyOrigin,
  };
}

/** Why the coins are not what the coin list says, or null once their own transactions agree. */
async function refusalOfParents(
  inputs: BumpInput[],
  readParents: CheckBumpArgs['readParents']
): Promise<'input-not-checked' | 'coin-answers-differ' | null> {
  const coins = inputs.map(({ script, txid, valueSats, vout }) => ({
    outpoint: coinOutpoint({ txid, vout }),
    txid,
    vout,
    script,
    amount: BigInt(valueSats),
    isProven: false,
  }));
  const [read] = await Promise.allSettled([readParents(coins)]);
  if (read.status === 'rejected') return 'input-not-checked';
  const states = coins.map(({ outpoint }) => read.value.get(outpoint)?.state);
  if (states.includes('mismatch')) return 'coin-answers-differ';
  return states.every(state => state === 'found') ? null : 'input-not-checked';
}

function isOtherSpender(answer: ReplacedInputAnswer): answer is OtherSpender {
  return typeof answer === 'object' && 'spentBy' in answer;
}

/**
 * Why `txid` is no pending transaction any more, or null when no answer says so.
 * Its inputs can have different answers: a block is final, another transaction
 * can still be replaced itself, and nobody can mean a server that lags.
 */
function noLongerPending(txid: string, answers: PromiseSettledResult<ReplacedInputAnswer>[]) {
  const spenders = answers.flatMap(answer =>
    answer.status === 'fulfilled' && isOtherSpender(answer.value) ? [answer.value] : []
  );
  if (spenders.some(({ spentBy, height }) => spentBy === txid && height !== null))
    return 'confirmed';
  if (spenders.some(({ spentBy }) => spentBy !== null && spentBy !== txid)) return 'replaced';
  if (spenders.some(({ spentBy }) => spentBy === null)) return 'not-known-to-server';
  return null;
}

function sumOf(amounts: { valueSats: number }[]): number {
  return amounts.reduce((sum, { valueSats }) => sum + valueSats, 0);
}

/** Reads the coins and scans every input afresh; anything not proven refuses. */
export async function checkBump({
  read: originalRead,
  paymentAddress,
  readOwnAddresses,
  network,
  readDescendants,
  readCoins,
  readParents,
  payerOf,
  classify,
  isConfirmed,
}: CheckBumpArgs): Promise<BumpCheck> {
  if (!classify) return refused('not-checkable-here');
  if (originalRead.status === 'refused') return refused(originalRead.reason);
  const { original } = originalRead;
  if (!changePaysTheFee(original, paymentAddress)) return refused('change-output');
  const paid = original.outputs.flatMap(({ address }) => address ?? []);
  if (paid.length !== original.outputs.length) return refused('output-without-address');
  const paidScripts = paid.filter(address => !paysPublicKeyHash(address, network));
  if (paidScripts.length > 0) {
    const [own] = await Promise.allSettled([readOwnAddresses()]);
    if (own.status === 'rejected' || !own.value) return refused('own-addresses-not-known');
    const ownAddresses = own.value;
    if (paidScripts.some(address => !ownAddresses.has(address)))
      return refused('foreign-script-output');
  }

  const [read] = await Promise.allSettled([readCoins()]);
  if (read.status === 'rejected') return refused('coins-not-read');
  const coins = new Map(read.value.map(coin => [coinOutpoint(coin), coin]));
  const inputs = original.inputs.flatMap(input => ownInput(input, coins, payerOf) ?? []);
  const isEveryInputOwn = inputs.length > 0 && inputs.length === original.inputs.length;
  if (isEveryInputOwn) {
    const parents = await refusalOfParents(inputs, readParents);
    if (parents) return refused(parents);
    if (!isSignedByThisWallet(original, inputs)) return refused('signed-otherwise');
  }

  // Asked before an unknown input is refused: the account lists the coins of a
  // confirmed transaction no more, and then that is the reason.
  const scans = await Promise.allSettled(
    original.inputs.map(input => classify(coinOutpoint(input)))
  );
  const gone = noLongerPending(original.txid, scans);
  if (gone) return refused(gone);
  if (!isEveryInputOwn) return refused('input-not-known');
  const verdicts = scans.map(scan =>
    scan.status === 'fulfilled' && !isOtherSpender(scan.value)
      ? classificationVerdict(scan.value)
      : 'not-checked'
  );
  if (verdicts.includes('has-assets')) return refused('input-carries-assets');
  const unanswered = inputs.filter((_input, index) => verdicts[index] !== 'clean');
  if (unanswered.length > 0) {
    const reads = await Promise.allSettled(unanswered.map(({ txid }) => isConfirmed(txid)));
    const waits = reads.some(parent => parent.status === 'fulfilled' && !parent.value);
    return refused(waits ? 'input-unconfirmed' : 'input-not-checked');
  }

  // Last, so that the answer is as fresh as possible when the wallet signs.
  const spenders = await readDescendants(original);
  if (spenders.status === 'blocked') {
    return {
      status: 'refused',
      reason: 'spenders-blocked',
      message: replacementDescendantsMessage(spenders),
    };
  }
  return {
    status: 'allowed',
    original,
    inputs,
    originalFeeSats: sumOf(inputs) - sumOf(original.outputs),
    evicted: spenders,
  };
}
