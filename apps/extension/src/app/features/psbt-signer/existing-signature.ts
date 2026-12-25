import ecc from '@bitcoinerlab/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { tapLeafHash } from '@scure/btc-signer/payment';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import { getInputType, getPrevOut } from '@scure/btc-signer/utxo';
import { Transaction as LegacyTransaction, script as bitcoinScript } from 'bitcoinjs-lib';

import { defaultAllowedSighashTypes, ecdsaPublicKeyToSchnorr } from '@leather.io/bitcoin';
import { isError } from '@leather.io/utils';

import type { OwnPublicKeys } from './psbt-signing-plan';

/** @knipignore -- the spec compares the sentence with it. */
export const existingSignatureCopy = {
  invalid: (position: number) =>
    `Input ${position + 1} carries a signature of this wallet that is not valid, so nothing was signed.`,
  doesNotFit: (position: number) =>
    `Input ${position + 1} carries a signature of this wallet that does not fit this request, so nothing was signed.`,
  notCheckable: (position: number) =>
    `Input ${position + 1} carries a signature of this wallet that cannot be checked without the transaction its coin comes from, so nothing was signed.`,
  scriptsUnknown: (position: number) =>
    `Input ${position + 1} carries a signature of this wallet that cannot be checked, because the request does not say which scripts its address allows, so nothing was signed.`,
};

/** The strict check of the library: S in the lower half of the curve order. */
const isLowS = true;
const schnorrSignatureLength = 64;
/**
 * The sighash types a taproot signature may name in a 65th byte. 0x00 is the
 * default and has the 64-byte form only. BIP 341, "Common signature message"
 * and "Taproot key path spending"
 * (https://github.com/bitcoin/bips/blob/master/bip-0341.mediawiki).
 */
const taprootSighashTypes = [0x01, 0x02, 0x03, 0x81, 0x82, 0x83];

/** The sighash type a taproot signature names, or `null` when it has no valid form. */
export function schnorrSighashOf(signature: Uint8Array): number | null {
  if (signature.length === schnorrSignatureLength) return btc.SigHash.DEFAULT;
  const type = signature[schnorrSignatureLength];
  const isTyped = signature.length === schnorrSignatureLength + 1;
  return isTyped && taprootSighashTypes.includes(type) ? type : null;
}

/** The sighash type of an ECDSA signature, its last byte; null for an empty one. */
export function ecdsaSighashOf(signature: Uint8Array): number | null {
  return signature.at(-1) ?? null;
}

/** The output script of a taproot key that allows no script. */
function taprootScriptOf(xOnly: Uint8Array): Uint8Array {
  const [pubkey] = btc.utils.taprootTweakPubkey(xOnly, new Uint8Array());
  return btc.OutScript.encode({ type: 'tr', pubkey });
}

function isSame(a: Uint8Array | undefined, b: Uint8Array): boolean {
  return a !== undefined && bytesToHex(a) === bytesToHex(b);
}

/**
 * Whether a signature has the sighash type its input names, which is the one
 * the dialog shows and the plan allows. An input without a type takes the
 * default ones.
 */
function isSighashOfInput({ sighashType }: TransactionInput, signed: number): boolean {
  return sighashType ? signed === sighashType : defaultAllowedSighashTypes.includes(signed);
}

/** What the check of a signature found; `other-type` is a good one with a type the input does not take. */
type SignatureCheck = 'valid' | 'invalid' | 'other-type';

function checkOf(input: TransactionInput, sighash: number, isGood: boolean): SignatureCheck {
  if (!isGood) return 'invalid';
  return isSighashOfInput(input, sighash) ? 'valid' : 'other-type';
}

/** Checks a taproot signature by the hash its sighash type asks for. */
function verifySchnorr(
  tx: btc.Transaction,
  position: number,
  signature: Uint8Array,
  publicKey: Uint8Array,
  leaf?: { script: Uint8Array; version: number }
): SignatureCheck {
  const sighash = schnorrSighashOf(signature);
  if (sighash === null) return 'invalid';
  const coins = Array.from({ length: tx.inputsLength }, (_, at) => getPrevOut(tx.getInput(at)));
  const hash = tx.preimageWitnessV1(
    position,
    coins.map(({ script }) => script),
    sighash,
    coins.map(({ amount }) => amount),
    undefined,
    leaf?.script,
    leaf?.version
  );
  const isGood = ecc.verifySchnorr(hash, publicKey, signature.slice(0, schnorrSignatureLength));
  return checkOf(tx.getInput(position), sighash, isGood);
}

/**
 * Checks an ECDSA signature: DER, and the sighash type as its last byte. The
 * hash of a segwit v0 input commits to its amount, the one of a legacy input to
 * the script alone. Only the low form of S counts, because nodes do not relay
 * the high one (BIP 146).
 */
export function verifyEcdsa(
  tx: btc.Transaction,
  position: number,
  encoded: Uint8Array,
  publicKey: Uint8Array
): SignatureCheck {
  const input = tx.getInput(position);
  const { txType, last, lastScript } = getInputType(input);
  const { signature, hashType } = bitcoinScript.signature.decode(Buffer.from(encoded));
  if (txType === 'legacy') {
    // For SINGLE without an output at its position the library has another hash than the
    // nodes (1 in the other byte order), so such a signature is not valid here and refuses.
    const hash = LegacyTransaction.fromBuffer(Buffer.from(tx.unsignedTx)).hashForSignature(
      position,
      Buffer.from(lastScript),
      hashType
    );
    return checkOf(input, hashType, ecc.verify(hash, publicKey, signature, isLowS));
  }
  const script =
    last.type === 'wpkh' ? btc.OutScript.encode({ type: 'pkh', hash: last.hash }) : lastScript;
  const hash = tx.preimageWitnessV0(position, script, hashType, getPrevOut(input).amount);
  return checkOf(input, hashType, ecc.verify(hash, publicKey, signature, isLowS));
}

/**
 * Whether an input is a legacy one without its parent transaction. The amount
 * of such a coin rests on nothing but the request, so a signature on it is not
 * taken as checked.
 */
function isLegacyWithoutParent(input: TransactionInput): boolean {
  if (input.nonWitnessUtxo) return false;
  try {
    return getInputType(input, true).txType === 'legacy';
  } catch {
    // An input without the scripts its type needs: the check of the signature fails on it.
    return false;
  }
}

/**
 * Whether an input names our taproot key but not the scripts its address
 * commits to, so that the key its signature is for is not known.
 */
function isKeyPathWithoutScripts(input: TransactionInput, { segwit, taproot }: OwnPublicKeys) {
  const { tapKeySig, tapInternalKey, tapMerkleRoot } = input;
  if (!tapKeySig || tapMerkleRoot) return false;
  const { script } = getPrevOut(input);
  return [segwit, taproot].some(publicKey => {
    const xOnly = ecdsaPublicKeyToSchnorr(publicKey);
    return isSame(tapInternalKey, xOnly) && !isSame(taprootScriptOf(xOnly), script);
  });
}

/** Whether an input has its final scripts, so that nothing in it is left to sign. */
export function isFinalInput({ finalScriptSig, finalScriptWitness }: TransactionInput): boolean {
  return !!finalScriptSig?.length || !!finalScriptWitness?.length;
}

/** Finalizes every input that is not final yet; the library takes no input that already is. */
export function finalizeOpenInputs(tx: btc.Transaction) {
  for (let position = 0; position < tx.inputsLength; position++) {
    if (!isFinalInput(tx.getInput(position))) tx.finalizeIdx(position);
  }
}

/** A signature of ours: the type it names, null without a valid form, and its check. */
interface OwnSignature {
  sighash: number | null;
  /** Checks it in the transaction it stands in. */
  check(tx: btc.Transaction, position: number): SignatureCheck;
}

/** Every signature of ours an input carries that is not final. */
function ownSignaturesOf(input: TransactionInput, keys: OwnPublicKeys): OwnSignature[] {
  const { script } = getPrevOut(input);
  return [keys.segwit, keys.taproot].flatMap(publicKey => {
    const xOnly = ecdsaPublicKeyToSchnorr(publicKey);
    const signatures = (input.partialSig ?? [])
      .filter(([signer]) => isSame(signer, publicKey))
      .map(
        ([, signature]): OwnSignature => ({
          sighash: ecdsaSighashOf(signature),
          check: (tx, position) => verifyEcdsa(tx, position, signature, publicKey),
        })
      );

    for (const [{ pubKey, leafHash }, signature] of input.tapScriptSig ?? []) {
      if (!isSame(pubKey, xOnly)) continue;
      const leaf = (input.tapLeafScript ?? [])
        .map(([, versioned]) => ({
          script: versioned.subarray(0, -1),
          version: versioned[versioned.length - 1],
        }))
        .find(candidate => isSame(tapLeafHash(candidate.script, candidate.version), leafHash));
      signatures.push({
        sighash: schnorrSighashOf(signature),
        check: (tx, position) =>
          leaf ? verifySchnorr(tx, position, signature, xOnly, leaf) : 'invalid',
      });
    }

    const { tapKeySig, tapInternalKey, tapMerkleRoot = new Uint8Array() } = input;
    const [outputKey] = btc.utils.taprootTweakPubkey(xOnly, tapMerkleRoot);
    const isOurKeyPath =
      isSame(tapInternalKey, xOnly) ||
      isSame(btc.OutScript.encode({ type: 'tr', pubkey: outputKey }), script);
    if (tapKeySig && isOurKeyPath) {
      signatures.push({
        sighash: schnorrSighashOf(tapKeySig),
        check: (tx, position) => verifySchnorr(tx, position, tapKeySig, outputKey),
      });
    }
    return signatures;
  });
}

/** Whether nothing of ours is left to sign at an input: it is final, or has a signature of ours. */
export function isSignedBefore(input: TransactionInput, keys: OwnPublicKeys): boolean {
  return isFinalInput(input) || ownSignaturesOf(input, keys).length > 0;
}

/** Whether this is an ECDSA signature with its sighash type: DER, which names its own length. */
function isEcdsaSignature(data: Uint8Array): boolean {
  return data[0] === 0x30 && data[1] === data.length - 3;
}

/**
 * The type of every signature a final input carries, whatever its scripts are. When none can
 * be read it counts as one for the whole transaction, so that the coins are noted.
 */
export function finalSighashesOf(input: TransactionInput): number[] {
  const pushed = input.finalScriptSig ? btc.Script.decode(input.finalScriptSig) : [];
  const found = [...(input.finalScriptWitness ?? []), ...pushed].flatMap(data => {
    if (!(data instanceof Uint8Array)) return [];
    const type = isEcdsaSignature(data) ? ecdsaSighashOf(data) : schnorrSighashOf(data);
    return type === null ? [] : [type];
  });
  return found.length > 0 ? found : [btc.SigHash.ALL];
}

/**
 * The types of the signatures that made an input of ours final. It is ours when its witness
 * ends with our key (a plain address) or with a script that names it, before the control
 * block in a script leaf, and with a signature alone when the coin is on our taproot address.
 */
function ownFinalSighashes(input: TransactionInput, { segwit, taproot }: OwnPublicKeys) {
  const witness = input.finalScriptWitness ?? [];
  if (witness.length === 0) return [];
  if (witness.length === 1) {
    const ours = taprootScriptOf(ecdsaPublicKeyToSchnorr(taproot));
    return isSame(getPrevOut(input).script, ours) ? finalSighashesOf(input) : [];
  }
  const ends = witness.slice(-2).map(bytesToHex);
  const isOurs = [segwit, taproot].some(publicKey => {
    const xOnly = bytesToHex(ecdsaPublicKeyToSchnorr(publicKey));
    return ends.some(end => end.includes(xOnly));
  });
  return isOurs ? finalSighashesOf(input) : [];
}

/** The type of every signature of ours an input carries; null for one without a valid form. */
export function ownSighashesOf(input: TransactionInput, keys: OwnPublicKeys): (number | null)[] {
  // Nobody can sign for a coin the request does not show.
  if (!input.witnessUtxo && !input.nonWitnessUtxo) return [];
  return [
    ...ownFinalSighashes(input, keys),
    ...ownSignaturesOf(input, keys).map(({ sighash }) => sighash),
  ];
}

/**
 * Throws when an input carries a signature of ours that does not hold for this
 * very transaction, or cannot be checked: a request with it would come back as
 * if the wallet had signed. An input that is already final has nothing left to
 * sign and stays as it is.
 */
function assertOwnSignatures(tx: btc.Transaction, position: number, keys: OwnPublicKeys): void {
  const input = tx.getInput(position);
  if (isFinalInput(input)) return;
  const signatures = ownSignaturesOf(input, keys);
  if (signatures.length === 0) return;
  if (isLegacyWithoutParent(input)) throw new Error(existingSignatureCopy.notCheckable(position));
  if (isKeyPathWithoutScripts(input, keys)) {
    throw new Error(existingSignatureCopy.scriptsUnknown(position));
  }
  const found = signatures.map(({ check }): SignatureCheck => {
    try {
      return check(tx, position);
    } catch {
      // A signature that cannot even be decoded is not a valid one.
      return 'invalid';
    }
  });
  if (found.includes('invalid')) throw new Error(existingSignatureCopy.invalid(position));
  if (found.includes('other-type')) throw new Error(existingSignatureCopy.doesNotFit(position));
}

/** Why a request is refused for a signature of ours it carries, or `null`. */
export function refusalOfExistingSignatures(
  tx: btc.Transaction,
  positions: number[],
  keys: OwnPublicKeys
): string | null {
  try {
    positions.forEach(position => assertOwnSignatures(tx, position, keys));
    return null;
  } catch (error) {
    return isError(error) ? error.message : 'A signature in this request cannot be checked.';
  }
}
