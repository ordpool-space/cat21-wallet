import { type UtxoClassification, classificationVerdict } from 'ordpool-sdk/core';

import type { BitcoinTx, OwnedUtxo } from '@leather.io/models';

import { coinOutpoint } from '@app/features/plain-send-coins/plain-send-coins.model';

/**
 * Whether the fee of a pending transaction may be raised (HARD RULE #2).
 *
 * A replacement keeps the original's inputs and outputs and takes the higher
 * fee out of the change, so every sat behind the cut moves. That is harmless
 * only while the inputs carry nothing: a fee bump needs clean inputs. The
 * change must be the last output, and output 0 of an nLockTime 21 transaction
 * holds the cat it mints, whose size stays as minted.
 */

const cannotBeRaised =
  'The fee of this transaction cannot be raised, because it could move or lose a cat, an inscription, a rune or a rare sat.';
const couldNotBeChecked =
  'The fee cannot be raised right now, because the coins of this transaction could not be checked. Try again in a moment.';
const notCheckableHere =
  'The fee of this transaction cannot be raised on this network, because its coins cannot be checked for cats and other assets here.';

/** An input of the replacement: the account's own coin with the key that signs it. */
export interface BumpInput {
  txid: string;
  vout: number;
  valueSats: number;
  script: Uint8Array;
  keyOrigin: string;
}

const refusalMessages = {
  /** Not exactly one output at the payment address, not the last one, or the minted cat's. */
  'change-output': cannotBeRaised,
  /** An output that pays no address, which the replacement cannot repeat. */
  'output-without-address': cannotBeRaised,
  /** An input that is no coin of the payment addresses, or whose script is another. */
  'input-not-known': cannotBeRaised,
  'input-carries-assets': cannotBeRaised,
  'coins-not-read': couldNotBeChecked,
  'input-not-checked': couldNotBeChecked,
  /** The network has no content index. */
  'not-checkable-here': notCheckableHere,
};
type BumpRefusal = keyof typeof refusalMessages;

export type BumpCheck =
  | { status: 'allowed'; inputs: BumpInput[] }
  | { status: 'refused'; reason: BumpRefusal; message: string };

type BumpTx = Pick<BitcoinTx, 'locktime' | 'vin' | 'vout'>;

/** The address, script and key origin the account derives for a coin. */
interface CoinPayer {
  address: string;
  script: Uint8Array;
  keyOrigin: string;
}

interface CheckBumpArgs {
  tx: BumpTx;
  /** The account's payment address (0/0), where the wallet puts its change. */
  paymentAddress: string;
  /** The payment coins as the network has them now, those a pending transaction spends included. */
  readCoins(): Promise<OwnedUtxo[]>;
  /** Throws for a coin whose path belongs to no key of the account. */
  payerOf(coin: OwnedUtxo): CoinPayer;
  /** The content scan of one coin; null on a network without content indexes. */
  classify: ((outpoint: string) => Promise<UtxoClassification>) | null;
}

function refused(reason: BumpRefusal): BumpCheck {
  return { status: 'refused', reason, message: refusalMessages[reason] };
}

/** One output pays the payment address, it is the last, and it is not the minted cat's. */
function changePaysTheFee({ locktime, vout }: BumpTx, paymentAddress: string): boolean {
  const paying = vout.flatMap((output, index) =>
    output.scriptpubkey_address === paymentAddress ? [index] : []
  );
  if (paying.length !== 1 || paying[0] !== vout.length - 1) return false;
  return !(locktime === 21 && paying[0] === 0);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The input as the account's own coin, or null: it is not in the coin set, no
 * key of the account is at its path, or address, script or value differ from
 * what the spent output says.
 */
function ownInput(
  input: BumpTx['vin'][number],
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
  const matches =
    coin.address === payer.address &&
    input.prevout.scriptpubkey_address === payer.address &&
    input.prevout.scriptpubkey === toHex(payer.script) &&
    input.prevout.value === coin.value;
  if (!matches) return null;
  return {
    txid: input.txid,
    vout: input.vout,
    valueSats: coin.value,
    script: payer.script,
    keyOrigin: payer.keyOrigin,
  };
}

/** Reads the coins and scans every input afresh; anything not proven refuses. */
export async function checkBump({
  tx,
  paymentAddress,
  readCoins,
  payerOf,
  classify,
}: CheckBumpArgs): Promise<BumpCheck> {
  if (!classify) return refused('not-checkable-here');
  if (!changePaysTheFee(tx, paymentAddress)) return refused('change-output');
  if (tx.vout.some(output => !output.scriptpubkey_address)) {
    return refused('output-without-address');
  }

  const [read] = await Promise.allSettled([readCoins()]);
  if (read.status === 'rejected') return refused('coins-not-read');
  const coins = new Map(read.value.map(coin => [coinOutpoint(coin), coin]));
  const inputs = tx.vin.flatMap(input => ownInput(input, coins, payerOf) ?? []);
  if (inputs.length === 0 || inputs.length !== tx.vin.length) return refused('input-not-known');

  const scans = await Promise.allSettled(inputs.map(input => classify(coinOutpoint(input))));
  const verdicts = scans.map(scan =>
    scan.status === 'fulfilled' ? classificationVerdict(scan.value) : 'not-checked'
  );
  if (verdicts.includes('has-assets')) return refused('input-carries-assets');
  if (verdicts.some(verdict => verdict !== 'clean')) return refused('input-not-checked');
  return { status: 'allowed', inputs };
}
