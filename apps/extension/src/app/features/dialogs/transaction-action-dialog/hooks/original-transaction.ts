import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { RawOldTx, RawTx } from '@scure/btc-signer/script';

import { getAddressFromOutScript } from '@leather.io/bitcoin';

import { ecdsaSighashOf, verifyEcdsa } from '@app/features/psbt-signer/existing-signature';
import { txidOf } from '@app/features/psbt-signer/parent-transaction';

/**
 * A waiting transaction as its own bytes say it, never as a list of a server
 * does. The txid covers inputs, recipients, amounts and the locktime, and the
 * signatures of this wallet cover all of them (`isSignedByThisWallet`), so a
 * replacement takes them from here.
 */

export interface OriginalOutput {
  script: Uint8Array;
  valueSats: number;
  /** Null for a script without an address on this network, such as a data output. */
  address: string | null;
}

export interface OriginalInput {
  txid: string;
  vout: number;
  sequence: number;
  scriptSig: Uint8Array;
  witness: Uint8Array[];
}

export interface OriginalTransaction {
  txid: string;
  version: number;
  locktime: number;
  weight: number;
  inputs: OriginalInput[];
  outputs: OriginalOutput[];
}

function toSats(amount: bigint): number {
  const sats = Number(amount);
  if (!Number.isSafeInteger(sats)) throw new Error('An amount is no number of sats.');
  return sats;
}

/** Reads the bytes of a transaction; throws on bytes that are none. */
export function readOriginal(rawTx: string, network: typeof btc.NETWORK): OriginalTransaction {
  const bytes = hexToBytes(rawTx.trim());
  const { inputs, lockTime, outputs, version, witnesses } = RawTx.decode(bytes);
  const bare = { version, inputs, outputs, lockTime };
  return {
    txid: txidOf(bare),
    version,
    locktime: lockTime,
    // A byte outside the witnesses weighs four units, one inside them one (BIP 141).
    weight: 3 * RawOldTx.encode(bare).length + bytes.length,
    inputs: inputs.map(({ finalScriptSig, index, sequence, txid }, position) => ({
      txid: bytesToHex(txid),
      vout: index,
      sequence,
      scriptSig: finalScriptSig,
      witness: witnesses?.[position] ?? [],
    })),
    outputs: outputs.map(({ amount, script }) => ({
      script,
      valueSats: toSats(amount),
      address: getAddressFromOutScript(script, network) || null,
    })),
  };
}

/**
 * The coin an input spends, and the key of this wallet it is held with.
 * @knipignore -- also read by the spec, which knip does not count.
 */
export interface CoinOfInput {
  script: Uint8Array;
  valueSats: number;
  publicKey: Uint8Array;
}

/**
 * Whether every input is a plain segwit one this wallet signed over the whole
 * transaction: an empty scriptSig, and a witness of exactly one signature and
 * the public key of the coin. The signature names SIGHASH_ALL and is valid for
 * the script and the amount of the coin. The library checks its form: strict
 * DER and the low half of S.
 */
export function isSignedByThisWallet(
  original: OriginalTransaction,
  coins: readonly CoinOfInput[]
): boolean {
  const { inputs, locktime, outputs, version } = original;
  if (inputs.length === 0 || inputs.length !== coins.length) return false;
  try {
    const tx = new btc.Transaction({
      version,
      lockTime: locktime,
      allowUnknownOutputs: true,
      disableScriptCheck: true,
    });
    inputs.forEach(({ sequence, txid, vout }, position) => {
      const { script, valueSats } = coins[position];
      tx.addInput({
        txid,
        index: vout,
        sequence,
        witnessUtxo: { script, amount: BigInt(valueSats) },
      });
    });
    outputs.forEach(({ script, valueSats }) => tx.addOutput({ script, amount: BigInt(valueSats) }));
    return inputs.every(({ scriptSig, witness }, position) => {
      const { publicKey } = coins[position];
      const [signature, signer, ...others] = witness;
      if (scriptSig.length > 0 || !signature || !signer || others.length > 0) return false;
      if (bytesToHex(signer) !== bytesToHex(publicKey)) return false;
      if (ecdsaSighashOf(signature) !== btc.SigHash.ALL) return false;
      return verifyEcdsa(tx, position, signature, publicKey) === 'valid';
    });
  } catch {
    // A signature or a script that cannot be read is not one of this wallet.
    return false;
  }
}
