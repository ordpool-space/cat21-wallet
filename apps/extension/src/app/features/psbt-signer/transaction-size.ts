import * as btc from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';

/**
 * Bytes of a signature with its sighash type, where the finished one can be a
 * byte longer: DER with a 32-byte R and S, and the 64-byte form of BIP 340.
 */
const ecdsaBytes = 71;
const schnorrBytes = 64;
const publicKeyBytes = 33;
/** Version, lock time, and the outpoint, script length and sequence of an input. */
const versionAndLockTimeBytes = 8;
const inputBytes = 32 + 4 + 4;
const amountBytes = 8;
/** The marker and flag of a transaction with a witness (BIP 144), one weight unit each. */
const witnessFlagWeight = 2;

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

/** How many ECDSA signatures a script takes at least, as far as it or the input shows. */
function signaturesFor(script: Uint8Array, { partialSig = [] }: TransactionInput): number {
  const output = btc.OutScript.decode(script);
  return output.type === 'ms' ? output.m : partialSig.length;
}

/** The items before a multisig script start with an empty one (BIP 147). */
function multisigDummy(script: Uint8Array): number[] {
  return btc.OutScript.decode(script).type === 'ms' ? [0] : [];
}

/**
 * The shortest spend of a taproot coin. A signature over a leaf shows that the
 * leaf is revealed; without one the key path is possible, which is shorter.
 */
function taprootSpend(input: TransactionInput, isByLeaf: boolean): Spend {
  const { tapKeySig, tapLeafScript = [], tapScriptSig = [] } = input;
  const isLeafSigned = tapScriptSig.length > 0 && !tapKeySig;
  if (tapLeafScript.length === 0 || !(isByLeaf || isLeafSigned)) {
    return { scriptSig: 0, witness: [schnorrBytes] };
  }
  const leaves = tapLeafScript.map(([{ merklePath }, script]) => [
    schnorrBytes,
    // The last byte is the leaf version, which stands in the control block.
    script.length - 1,
    33 + 32 * merklePath.length,
  ]);
  return {
    scriptSig: 0,
    witness: leaves.reduce((least, leaf) => (sum(leaf) < sum(least) ? leaf : least)),
  };
}

function hashedSpend(script: Uint8Array, input: TransactionInput, isByLeaf: boolean): Spend {
  const { type } = btc.OutScript.decode(script);
  const { redeemScript, witnessScript } = input;
  if (type === 'pkh') {
    return { scriptSig: pushed(ecdsaBytes) + pushed(publicKeyBytes), witness: [] };
  }
  if (type === 'wpkh') return { scriptSig: 0, witness: [ecdsaBytes, publicKeyBytes] };
  if (type === 'tr') return taprootSpend(input, isByLeaf);
  if (type === 'wsh' && witnessScript) {
    return {
      scriptSig: 0,
      witness: [
        ...multisigDummy(witnessScript),
        ...times(signaturesFor(witnessScript, input), ecdsaBytes),
        witnessScript.length,
      ],
    };
  }
  if (type !== 'sh' || !redeemScript) return notShown;
  const wrapped = btc.OutScript.decode(redeemScript).type;
  if (wrapped === 'wpkh' || wrapped === 'wsh') {
    const { witness } = hashedSpend(redeemScript, { ...input, redeemScript: undefined }, isByLeaf);
    return { scriptSig: pushed(redeemScript.length), witness };
  }
  return {
    scriptSig:
      multisigDummy(redeemScript).length +
      signaturesFor(redeemScript, input) * pushed(ecdsaBytes) +
      pushed(redeemScript.length),
    witness: [],
  };
}

function spendOf(input: TransactionInput, isByLeaf: boolean): Spend {
  const { finalScriptSig, finalScriptWitness, index = 0, nonWitnessUtxo, witnessUtxo } = input;
  if (finalScriptSig?.length || finalScriptWitness?.length) {
    return {
      scriptSig: finalScriptSig?.length ?? 0,
      witness: (finalScriptWitness ?? []).map(item => item.length),
    };
  }
  const script = (nonWitnessUtxo?.outputs[index] ?? witnessUtxo)?.script;
  if (!script) return notShown;
  try {
    return hashedSpend(script, input, isByLeaf);
  } catch {
    // A script that cannot be read says nothing about what spends it.
    return notShown;
  }
}

/**
 * The size of the finished transaction in vbytes, or less: a signature that is
 * still missing counts with the shortest form its coin allows, and what the
 * request does not show counts nothing. A rate worked out with it is never too
 * low, whatever the signers do, except for a signature shorter than usual.
 *
 * `isByLeaf` says that our key signs the taproot coin at that position through
 * a leaf, which the request cannot show before the signature.
 */
export function leastVsize(
  tx: btc.Transaction,
  isByLeaf: (position: number) => boolean = () => false
): number {
  const spends = Array.from({ length: tx.inputsLength }, (_, position) =>
    spendOf(tx.getInput(position), isByLeaf(position))
  );
  const outputs = Array.from(
    { length: tx.outputsLength },
    (_, vout) => amountBytes + withLength(tx.getOutput(vout).script?.length ?? 0)
  );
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
