import { bytesToHex } from '@noble/hashes/utils';
import { OutScript, SigHash } from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import { getPrevOut } from '@scure/btc-signer/utxo';
import { script as bitcoinScript } from 'bitcoinjs-lib';

import { ecdsaPublicKeyToSchnorr } from '@leather.io/bitcoin';

import { isFinalInput, schnorrSighashOf } from './existing-signature';
import { withoutAnnex } from './input-form';

/**
 * What signatures that are there already fix of the transaction, the weakest first:
 *   - `none`: no output
 *   - `unknown`: nobody can say
 *   - `one`: the output at the position of the coin
 *   - `every-output`: all outputs, while others can still add coins
 *   - `every`: all outputs and all coins
 */
const weakestFirst = ['none', 'unknown', 'one', 'every-output', 'every'] as const;
export type OutputsFixed = (typeof weakestFirst)[number];

/** The part of a sighash type that says which outputs it covers. */
const outputsMask = 0x1f;
/** The flag of a sighash type whose signature fixes no other coin (ANYONECANPAY). */
const anyoneCanPay = 0x80;
const compressedKeyLength = 33;

/** The sighash type in the last byte of an ECDSA signature, or `null` when it has no valid form. */
function ecdsaSighashOf(signature: Uint8Array): number | null {
  try {
    return bitcoinScript.signature.decode(Buffer.from(signature)).hashType;
  } catch {
    return null;
  }
}

/** The signature in the final scripts of a coin that needs one key and no other script. */
function finalSighashOf(input: TransactionInput): number | null {
  const { finalScriptSig = new Uint8Array(), finalScriptWitness: witness = [] } = input;
  const { type } = OutScript.decode(getPrevOut(input).script);
  if (type === 'tr') {
    const stack = withoutAnnex(witness);
    return stack.length === 1 ? schnorrSighashOf(stack[0]) : null;
  }
  if (type === 'pkh') {
    const pushed = bitcoinScript.decompile(Buffer.from(finalScriptSig)) ?? [];
    const [signature] = pushed;
    return pushed.length === 2 && typeof signature === 'object' ? ecdsaSighashOf(signature) : null;
  }
  // A nested P2WPKH pushes its 22-byte program: OP_0 and a 20-byte key hash.
  const isKeyHash =
    type === 'wpkh' || (type === 'sh' && /^160014.{40}$/u.test(bytesToHex(finalScriptSig)));
  const [signature, publicKey] = witness;
  return isKeyHash && witness.length === 2 && publicKey.length === compressedKeyLength
    ? ecdsaSighashOf(signature)
    : null;
}

interface CarriedArgs {
  /** Whether nobody else can spend the coin: then every signature on it is ours. */
  isOurKeyAlone: boolean;
  position: number;
  outputsLength: number;
}

/**
 * What the signatures an input already carries for one of `publicKeys` fix of
 * the transaction, as the request gives them, or `null` when it carries none.
 * Nobody knows which of several is used, so the weakest counts. Read is the type
 * in the bytes of the signature, not the one the input names. A final input
 * whose script decides which signature counts is not known.
 */
export function outputsFixedBySignatures(
  input: TransactionInput,
  publicKeys: readonly Uint8Array[],
  { isOurKeyAlone, position, outputsLength }: CarriedArgs
): OutputsFixed | null {
  const { partialSig = [], tapInternalKey, tapKeySig, tapScriptSig = [] } = input;
  const own = new Set(
    publicKeys.flatMap(key => [bytesToHex(key), bytesToHex(ecdsaPublicKeyToSchnorr(key))])
  );
  function isOurs(key: Uint8Array | undefined) {
    return isOurKeyAlone || (key !== undefined && own.has(bytesToHex(key)));
  }
  const types = [
    ...(isFinalInput(input) ? [finalSighashOf(input)] : []),
    ...partialSig.flatMap(([key, signature]) => (isOurs(key) ? [ecdsaSighashOf(signature)] : [])),
    ...tapScriptSig.flatMap(([{ pubKey }, signature]) =>
      isOurs(pubKey) ? [schnorrSighashOf(signature)] : []
    ),
    ...(tapKeySig && isOurs(tapInternalKey) ? [schnorrSighashOf(tapKeySig)] : []),
  ];

  function fixedBy(type: number | null): OutputsFixed {
    if (type === null) return 'unknown';
    const outputs = type & outputsMask;
    if (outputs === SigHash.NONE) return 'none';
    if (outputs !== SigHash.SINGLE) return (type & anyoneCanPay) !== 0 ? 'every-output' : 'every';
    if (position < outputsLength) return 'one';
    // Without an output at its position, SINGLE fixes none before taproot (BIP 143,
    // "hashOutputs"; a legacy one signs the number 1) and is not valid in taproot (BIP 341).
    return OutScript.decode(getPrevOut(input).script).type === 'tr' ? 'unknown' : 'none';
  }
  const fixed = types.map(fixedBy);
  return weakestFirst.find(candidate => fixed.includes(candidate)) ?? null;
}
