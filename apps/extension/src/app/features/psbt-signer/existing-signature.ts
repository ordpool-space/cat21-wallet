import ecc from '@bitcoinerlab/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { tapLeafHash } from '@scure/btc-signer/payment';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import { getInputType, getPrevOut } from '@scure/btc-signer/utxo';
import { Transaction as LegacyTransaction, script as bitcoinScript } from 'bitcoinjs-lib';

import { ecdsaPublicKeyToSchnorr } from '@leather.io/bitcoin';

import type { OwnPublicKeys } from './psbt-signing-plan';

/** @knipignore -- the spec compares the sentence with it. */
export const existingSignatureCopy = {
  invalid: (position: number) =>
    `Input ${position + 1} carries a signature of this wallet that is not valid, so nothing was signed.`,
  notCheckable: (position: number) =>
    `Input ${position + 1} carries a signature of this wallet that cannot be checked without the transaction its coin comes from, so nothing was signed.`,
};

const schnorrSignatureLength = 64;

function isSame(a: Uint8Array | undefined, b: Uint8Array): boolean {
  return a !== undefined && bytesToHex(a) === bytesToHex(b);
}

/** Checks a taproot signature: 64 bytes, and the sighash type when it is not the default. */
function verifySchnorr(
  tx: btc.Transaction,
  position: number,
  signature: Uint8Array,
  publicKey: Uint8Array,
  leaf?: { script: Uint8Array; version: number }
): boolean {
  const sighash = signature.at(schnorrSignatureLength) ?? btc.SigHash.DEFAULT;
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
  return ecc.verifySchnorr(hash, publicKey, signature.slice(0, schnorrSignatureLength));
}

/**
 * Checks an ECDSA signature: DER, and the sighash type as its last byte. The
 * hash of a segwit v0 input commits to its amount, the one of a legacy input to
 * the script alone.
 */
function verifyEcdsa(
  tx: btc.Transaction,
  position: number,
  encoded: Uint8Array,
  publicKey: Uint8Array
): boolean {
  const input = tx.getInput(position);
  const { txType, last, lastScript } = getInputType(input);
  const { signature, hashType } = bitcoinScript.signature.decode(Buffer.from(encoded));
  if (txType === 'legacy') {
    const hash = LegacyTransaction.fromBuffer(Buffer.from(tx.unsignedTx)).hashForSignature(
      position,
      Buffer.from(lastScript),
      hashType
    );
    return ecc.verify(hash, publicKey, signature);
  }
  const script =
    last.type === 'wpkh' ? btc.OutScript.encode({ type: 'pkh', hash: last.hash }) : lastScript;
  const hash = tx.preimageWitnessV0(position, script, hashType, getPrevOut(input).amount);
  return ecc.verify(hash, publicKey, signature);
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

/** Every signature of ours an input carries, each with its check. */
function ownSignatureChecks(
  tx: btc.Transaction,
  position: number,
  keys: OwnPublicKeys
): (() => boolean)[] {
  const input = tx.getInput(position);
  const { script } = getPrevOut(input);
  return [keys.segwit, keys.taproot].flatMap(publicKey => {
    const xOnly = ecdsaPublicKeyToSchnorr(publicKey);
    const checks = (input.partialSig ?? [])
      .filter(([signer]) => isSame(signer, publicKey))
      .map(
        ([, signature]) =>
          () =>
            verifyEcdsa(tx, position, signature, publicKey)
      );

    for (const [{ pubKey, leafHash }, signature] of input.tapScriptSig ?? []) {
      if (!isSame(pubKey, xOnly)) continue;
      const leaf = (input.tapLeafScript ?? [])
        .map(([, versioned]) => ({
          script: versioned.subarray(0, -1),
          version: versioned[versioned.length - 1],
        }))
        .find(candidate => isSame(tapLeafHash(candidate.script, candidate.version), leafHash));
      checks.push(() => !!leaf && verifySchnorr(tx, position, signature, xOnly, leaf));
    }

    const { tapKeySig, tapInternalKey, tapMerkleRoot = new Uint8Array() } = input;
    const [outputKey] = btc.utils.taprootTweakPubkey(xOnly, tapMerkleRoot);
    const isOurKeyPath =
      isSame(tapInternalKey, xOnly) ||
      isSame(btc.OutScript.encode({ type: 'tr', pubkey: outputKey }), script);
    if (tapKeySig && isOurKeyPath) {
      checks.push(() => verifySchnorr(tx, position, tapKeySig, outputKey));
    }
    return checks;
  });
}

/**
 * Whether an input already carries a signature of ours, so that it counts as
 * signed. One that does not hold for this very transaction, or cannot be
 * checked, is an error: a request with it would come back as if the wallet had
 * signed. An input that is already final has nothing left to sign and stays as
 * it is.
 */
export function carriesOwnSignature(
  tx: btc.Transaction,
  position: number,
  keys: OwnPublicKeys
): boolean {
  const input = tx.getInput(position);
  if (isFinalInput(input)) return true;
  const checks = ownSignatureChecks(tx, position, keys);
  if (checks.length === 0) return false;
  if (isLegacyWithoutParent(input)) throw new Error(existingSignatureCopy.notCheckable(position));
  const areValid = checks.every(check => {
    try {
      return check();
    } catch {
      // A signature that cannot even be decoded is not a valid one.
      return false;
    }
  });
  if (!areValid) throw new Error(existingSignatureCopy.invalid(position));
  return true;
}
