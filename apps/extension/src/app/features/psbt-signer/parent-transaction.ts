import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import { RawOldTx } from '@scure/btc-signer/script';

/** A whole transaction without its witnesses: exactly what its txid is the hash of. */
export type ParentTransaction = NonNullable<TransactionInput['nonWitnessUtxo']>;

export function txidOf(transaction: ParentTransaction): string {
  return bytesToHex(sha256(sha256(RawOldTx.encode(transaction))).reverse());
}

interface DescribedCoin {
  txid: string;
  vout: number;
  script: Uint8Array;
  amount: bigint;
}

/**
 * Whether `parent` proves who owns the coin and how much it is: its hash is the
 * txid the input names, and its output has this script and this amount. It says
 * nothing about what the coin carries.
 */
export function isCoinProven(
  parent: ParentTransaction | undefined,
  { txid, vout, script, amount }: DescribedCoin
): boolean {
  const output = parent?.outputs[vout];
  return (
    parent !== undefined &&
    output !== undefined &&
    txidOf(parent) === txid &&
    bytesToHex(output.script) === bytesToHex(script) &&
    output.amount === amount
  );
}
