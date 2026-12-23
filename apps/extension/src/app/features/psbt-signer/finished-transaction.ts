import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import { sha256x2 } from '@scure/btc-signer/utils';

import { defaultAllowedSighashTypes } from '@leather.io/bitcoin';

import { finalizeOpenInputs, schnorrSighashOf } from './existing-signature';

/** The sighash type of every signature an input carries; null for one without a valid form. */
function sighashesOf({ partialSig = [], tapKeySig, tapScriptSig = [] }: TransactionInput) {
  return [
    // The last byte of an ECDSA signature is its type.
    ...partialSig.map(([, signature]) => signature[signature.length - 1]),
    ...(tapKeySig ? [tapKeySig] : []).map(schnorrSighashOf),
    ...tapScriptSig.map(([, signature]) => schnorrSighashOf(signature)),
  ];
}

/**
 * The transaction a site could send as it is, or null: every input is signed, and every
 * signature is for the whole transaction. An ask, whose signature leaves the other
 * inputs and outputs open, is none.
 */
export function finishedTransactionOf(signed: btc.Transaction): string | null {
  const inputs = Array.from({ length: signed.inputsLength }, (_, at) => signed.getInput(at));
  const isForAll = inputs
    .flatMap(sighashesOf)
    .every(type => type !== null && defaultAllowedSighashTypes.includes(type));
  if (!isForAll) return null;
  try {
    const finished = btc.Transaction.fromPSBT(signed.toPSBT(), {
      allowUnknownInputs: true,
      allowUnknownOutputs: true,
      disableScriptCheck: true,
    });
    finalizeOpenInputs(finished);
    return finished.hex;
  } catch {
    // An input still lacks a signature.
    return null;
  }
}

/** The id a transaction with segwit inputs has before and after signing. */
export function txidBeforeSigning(tx: btc.Transaction): string {
  return bytesToHex(sha256x2(tx.unsignedTx).reverse());
}
