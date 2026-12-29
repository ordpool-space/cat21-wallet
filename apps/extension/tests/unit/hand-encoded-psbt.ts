import { bytesToHex } from '@noble/hashes/utils';

import { listTransaction } from './esplora-tx-fetch';

/**
 * PSBTs whose bytes are put together here (BIP 174), because the library refuses to write one
 * that says two things about a coin. A site can send them all the same.
 */

/** A number of `size` bytes, the lowest one first. */
function littleEndian(value: bigint, size: number) {
  const bytes = Uint8Array.from({ length: size }, (_, at) =>
    Number((value >> BigInt(8 * at)) & 0xffn)
  );
  return bytesToHex(bytes);
}
/** The bytes with their length before them, which is one byte below 0xfd (253). */
function withLength(hex: string) {
  const length = hex.length / 2;
  if (length >= 0xfd) throw new Error('This writes short parts only');
  return littleEndian(BigInt(length), 1) + hex;
}
function output(script: Uint8Array, amount: bigint) {
  return littleEndian(amount, 8) + withLength(bytesToHex(script));
}
/** Version 2, one input with an empty script, one output, no lock time. */
function transaction(txid: string, spent: string, index = 0) {
  const reversed = txid.match(/../gu)?.toReversed().join('') ?? '';
  return `0200000001${reversed}${littleEndian(BigInt(index), 4)}00ffffffff01${spent}00000000`;
}

interface HandEncodedCoin {
  /** The script of the coin. */
  script: Uint8Array;
  /** What the transaction the coin comes from says it holds. */
  sent: bigint;
  /** What the PSBT says it holds (`PSBT_IN_WITNESS_UTXO`); null when it does not say. */
  told: bigint | null;
  /** Whether the PSBT carries that transaction (`PSBT_IN_NON_WITNESS_UTXO`). */
  hasParent: boolean;
  /** Which output of that transaction the PSBT spends; it has only the first one, 0. */
  index?: number;
  to: { script: Uint8Array; amount: bigint };
}

/** A PSBT that spends one coin into one output, and the txid the coin comes from. */
export function handEncodedPsbt({ script, sent, told, hasParent, index, to }: HandEncodedCoin) {
  const parent = transaction('ee'.repeat(32), output(script, sent));
  const txid = listTransaction(Uint8Array.from(Buffer.from(parent, 'hex')));
  const unsigned = transaction(txid, output(to.script, to.amount), index);
  const hex = [
    '70736274ff',
    // The global map: the unsigned transaction (0x00).
    `0100${withLength(unsigned)}00`,
    // The map of the input: its parent transaction (0x00), then its coin (0x01).
    hasParent ? `0100${withLength(parent)}` : '',
    told === null ? '' : `0101${withLength(output(script, told))}`,
    '00',
    // The map of the output, empty.
    '00',
  ].join('');
  return { hex, txid };
}
