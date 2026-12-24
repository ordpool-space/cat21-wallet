import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import type { TransactionInput } from '@scure/btc-signer/psbt';
import { sha256x2 } from '@scure/btc-signer/utils';

import { defaultAllowedSighashTypes } from '@leather.io/bitcoin';

import type { TransactionToNote } from '@shared/cat21/send-order';

import {
  ecdsaSighashOf,
  finalizeOpenInputs,
  ownSighashesOf,
  schnorrSighashOf,
} from './existing-signature';
import type { OwnPublicKeys } from './psbt-signing-plan';

/** The sighash type of every signature an input carries; null for one without a valid form. */
function sighashesOf({ partialSig = [], tapKeySig, tapScriptSig = [] }: TransactionInput) {
  return [
    ...partialSig.map(([, signature]) => ecdsaSighashOf(signature)),
    ...(tapKeySig ? [tapKeySig] : []).map(schnorrSighashOf),
    ...tapScriptSig.map(([, signature]) => schnorrSighashOf(signature)),
  ];
}

/** Whether a signature of this type is for every input and output. */
function isForAll(type: number | null) {
  return type !== null && defaultAllowedSighashTypes.includes(type);
}

/** The transaction with every signature in its place; null while one is missing. */
function finishedHex(signed: btc.Transaction): string | null {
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

/**
 * What to note of a transaction a site gets signed: the coins of our signatures, whatever
 * the inputs of others carry or lack, since others can finish and send it. One signature of
 * ours for the whole transaction fixes it, whatever types the others of ours have.
 *
 * An ask is not noted: its signature (SINGLE with ANYONECANPAY) waits for a buyer who adds
 * their inputs, and its coin stays usable meanwhile. It is noted once somebody has signed
 * for the whole transaction and nothing is missing. `finish` completes a transaction whose
 * inputs the library does not know.
 */
export function transactionToNote(
  signed: btc.Transaction,
  keys: OwnPublicKeys,
  finish: (signed: btc.Transaction) => string | null = finishedHex
): TransactionToNote | null {
  const inputs = Array.from({ length: signed.inputsLength }, (_, at) => signed.getInput(at));
  const own = inputs.map(input => ({ input, sighashes: ownSighashesOf(input, keys) }));
  const outpoints = own.flatMap(({ input: { txid, index }, sighashes }) =>
    txid && sighashes.length > 0 ? [`${bytesToHex(txid)}:${index}`] : []
  );
  if (outpoints.length === 0) return null;

  const finished = finish(signed);
  const isAsk = own
    .flatMap(({ sighashes }) => sighashes)
    .every(type => type === btc.SigHash.SINGLE_ANYONECANPAY);
  if (isAsk && !(finished && inputs.flatMap(sighashesOf).some(isForAll))) return null;
  return { rawTx: finished ?? bytesToHex(signed.unsignedTx), outpoints };
}

/** The id a transaction with segwit inputs has before and after signing. */
export function txidBeforeSigning(tx: btc.Transaction): string {
  return bytesToHex(sha256x2(tx.unsignedTx).reverse());
}
