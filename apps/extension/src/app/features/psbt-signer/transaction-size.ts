import { sha256 } from '@noble/hashes/sha256';
import * as btc from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';

import { hash160, isLeafOf, isSame } from './input-form';

/**
 * Bytes of a signature with its sighash type, where the finished one can be a
 * byte longer: DER with a 32-byte R and S, and the 64-byte form of BIP 340.
 */
const ecdsaBytes = 71;
const schnorrBytes = 64;
const publicKeyBytes = 33;
/** The control block of a leaf that is alone in its tree (BIP 341). */
const controlBlockBytes = 33;
const merkleNodeBytes = 32;
/** Version, lock time, and the outpoint, script length and sequence of an input. */
const versionAndLockTimeBytes = 8;
const inputBytes = 32 + 4 + 4;
const amountBytes = 8;
/** The marker and flag of a transaction with a witness (BIP 144), one weight unit each. */
const witnessFlagWeight = 2;

/** The size of a transaction in vbytes: the smallest its coins allow, and the one the request states. */
export interface Vsize {
  least: number;
  stated: number;
}

/** The lengths of what spends a coin: its script, and the items of its witness. */
interface Spend {
  scriptSig: number;
  witness: number[];
}
const notShown: Spend = { scriptSig: 0, witness: [] };

function compactSize(length: number): number {
  if (length < 0xfd) return 1;
  return length <= 0xffff ? 3 : 5;
}
function withLength(length: number): number {
  return compactSize(length) + length;
}
/** Data in a script, with the opcode that pushes it. */
function pushed(length: number): number {
  if (length < 0x4c) return 1 + length;
  return (length <= 0xff ? 2 : 3) + length;
}
function times<T>(count: number, item: T): T[] {
  return Array.from({ length: count }, () => item);
}
function sum(numbers: number[]): number {
  return numbers.reduce((total, number) => total + number, 0);
}

/**
 * The items before a script that it takes at least: the signatures of a multisig
 * script after an empty item (BIP 147). What another script takes is not known.
 */
function itemsFor(script: Uint8Array): number[] {
  const output = btc.OutScript.decode(script);
  return output.type === 'ms' ? [0, ...times(output.m, ecdsaBytes)] : [];
}

/** The leaf a taproot coin has to be spent through: no key can spend it, and it has no other leaf. */
function onlyLeafOf(outputKey: Uint8Array, { tapLeafScript = [] }: TransactionInput) {
  return tapLeafScript.find(
    leaf =>
      leaf[0].merklePath.length === 0 &&
      isSame(leaf[0].internalKey, btc.TAPROOT_UNSPENDABLE_KEY) &&
      isLeafOf(outputKey, leaf)
  );
}

function taprootSpend(outputKey: Uint8Array, input: TransactionInput): Spend {
  const leaf = onlyLeafOf(outputKey, input);
  if (!leaf) return { scriptSig: 0, witness: [schnorrBytes] };
  // The last byte is the leaf version, which stands in the control block.
  return { scriptSig: 0, witness: [leaf[1].length - 1, controlBlockBytes] };
}

function witnessScriptSpend(hash: Uint8Array, { witnessScript }: TransactionInput): Spend {
  if (!witnessScript || !isSame(sha256(witnessScript), hash)) return notShown;
  return { scriptSig: 0, witness: [...itemsFor(witnessScript), witnessScript.length] };
}

function redeemScriptSpend(hash: Uint8Array, input: TransactionInput): Spend {
  const { redeemScript } = input;
  if (!redeemScript || !isSame(hash160(redeemScript), hash)) return notShown;
  const wrapped = btc.OutScript.decode(redeemScript);
  const scriptSig = pushed(redeemScript.length);
  if (wrapped.type === 'wpkh') return { scriptSig, witness: [ecdsaBytes, publicKeyBytes] };
  if (wrapped.type === 'wsh') {
    return { scriptSig, witness: witnessScriptSpend(wrapped.hash, input).witness };
  }
  return { scriptSig: sum(itemsFor(redeemScript).map(pushed)) + scriptSig, witness: [] };
}

/** The shortest spend of a coin with this script; a script the input names counts when it is the coin's. */
function shortestSpend(script: Uint8Array, input: TransactionInput): Spend {
  const output = btc.OutScript.decode(script);
  switch (output.type) {
    case 'pkh':
      return { scriptSig: pushed(ecdsaBytes) + pushed(publicKeyBytes), witness: [] };
    case 'wpkh':
      return { scriptSig: 0, witness: [ecdsaBytes, publicKeyBytes] };
    case 'tr':
      return taprootSpend(output.pubkey, input);
    case 'wsh':
      return witnessScriptSpend(output.hash, input);
    case 'sh':
      return redeemScriptSpend(output.hash, input);
    default:
      return notShown;
  }
}

/** The largest leaf of a taproot coin the input names, which can spend it as well as a key. */
function namedLeafOf(outputKey: Uint8Array, { tapLeafScript = [] }: TransactionInput) {
  const [largest] = tapLeafScript
    .filter(leaf => isLeafOf(outputKey, leaf))
    .sort(([, a], [, b]) => b.length - a.length);
  return largest;
}

/**
 * What the input itself gives to spend its coin: its final scripts, or the leaf it
 * names. A coin of a single key takes a signature and nothing else, whatever the
 * input says, and a script counts only when it is the coin's.
 */
function statedSpend(script: Uint8Array, input: TransactionInput): Spend {
  const { finalScriptSig = new Uint8Array(), finalScriptWitness = [] } = input;
  const output = btc.OutScript.decode(script);
  const isOfOneKey = output.type === 'pkh' || output.type === 'wpkh';
  if (!isOfOneKey && (finalScriptSig.length > 0 || finalScriptWitness.length > 0)) {
    return {
      scriptSig: finalScriptSig.length,
      witness: finalScriptWitness.map(({ length }) => length),
    };
  }
  const leaf = output.type === 'tr' ? namedLeafOf(output.pubkey, input) : undefined;
  if (!leaf) return shortestSpend(script, input);
  const [{ merklePath }, leafScript] = leaf;
  const controlBlock = controlBlockBytes + merklePath.length * merkleNodeBytes;
  return { scriptSig: 0, witness: [schnorrBytes, leafScript.length - 1, controlBlock] };
}

function spendOf(input: TransactionInput, spendWith: typeof shortestSpend): Spend {
  const { index = 0, nonWitnessUtxo, witnessUtxo } = input;
  const script = (nonWitnessUtxo?.outputs[index] ?? witnessUtxo)?.script;
  if (!script) return notShown;
  try {
    return spendWith(script, input);
  } catch {
    // A script that cannot be read says nothing about what spends it.
    return notShown;
  }
}

/** The size of a transaction with these inputs and outputs. */
function vsizeOf(spends: Spend[], outputs: number[]): number {
  const base =
    versionAndLockTimeBytes +
    compactSize(spends.length) +
    sum(spends.map(({ scriptSig }) => inputBytes + withLength(scriptSig))) +
    compactSize(outputs.length) +
    sum(outputs);
  const hasWitness = spends.some(({ witness }) => witness.length > 0);
  const witnesses = spends.map(
    ({ witness }) => compactSize(witness.length) + sum(witness.map(withLength))
  );
  const witnessWeight = hasWitness ? witnessFlagWeight + sum(witnesses) : 0;
  return Math.ceil((4 * base + witnessWeight) / 4);
}

/** Bytes of a transaction without inputs and outputs: version, lock time and the two counts. */
const emptyBytes = versionAndLockTimeBytes + 2;

interface TransactionMeter {
  sizeOf(inputs: number[], outputs: number[]): Vsize;
  /** Never above what `least` grows by with that input, so sums of it are safe from below. */
  leastWithInput(position: number): number;
  withOutput(vout: number): number;
  empty: number;
}

/**
 * Measures the finished transaction with some of its inputs and outputs.
 *
 * `least` is its size or less, from its outputs and its coins alone. An input
 * counts with the shortest usual spend of its coin: a taproot coin with one
 * signature, unless a leaf is the only way to spend it, and a script with the
 * signatures it cannot do without. Signatures and final scripts the request
 * carries do not count, because others can replace them, and a script counts only
 * when the coin commits to it. An input whose coin is not proven counts as if
 * nothing spent it.
 *
 * `stated` takes the coins, final scripts and leaves as the request gives them.
 *
 * The other three measure single parts in vbytes, without rounding.
 *
 * `isProven` says whether the coin at that position has the script the
 * transaction gives it.
 */
export function transactionMeter(
  tx: btc.Transaction,
  isProven: (position: number) => boolean
): TransactionMeter {
  const spends = Array.from({ length: tx.inputsLength }, (_, position) => {
    const input = tx.getInput(position);
    return {
      least: isProven(position) ? spendOf(input, shortestSpend) : notShown,
      stated: spendOf(input, statedSpend),
    };
  });
  const outputSizes = Array.from(
    { length: tx.outputsLength },
    (_, vout) => amountBytes + withLength(tx.getOutput(vout).script?.length ?? 0)
  );
  function sizeOf(inputs: number[], outputs: number[]): Vsize {
    const paid = outputs.map(vout => outputSizes[vout]);
    const least = vsizeOf(
      inputs.map(position => spends[position].least),
      paid
    );
    const stated = vsizeOf(
      inputs.map(position => spends[position].stated),
      paid
    );
    return { least, stated: Math.max(least, stated) };
  }
  return {
    sizeOf,
    leastWithInput(position) {
      const { scriptSig, witness } = spends[position].least;
      const items = witness.length > 0 ? compactSize(witness.length) : 0;
      return inputBytes + withLength(scriptSig) + (items + sum(witness.map(withLength))) / 4;
    },
    withOutput: vout => outputSizes[vout],
    empty: emptyBytes,
  };
}
