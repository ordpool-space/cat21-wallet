import ecc from '@bitcoinerlab/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { Transaction, crypto } from 'bitcoinjs-lib';

import { createBitcoinAddress, createToSpendTx } from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';

import { listTransaction } from './esplora-tx-fetch';
import { segwitKey, segwitPayment, taprootKey, taprootPayment } from './psbt-signing-wallet';

/**
 * Messages in the form BIP 322 gives them, and a verifier that reads a finished
 * transaction as a signature on one (BIP 322, "Verification Process"). It works
 * out the hashes with bitcoinjs-lib, which the signer does not use.
 */

type Input = Parameters<btc.Transaction['addInput']>[0];

/** The one output of a signed message: 0 sats to OP_RETURN alone. */
export const messageOutput = { script: hexToBytes('6a'), amount: 0n };

const payments = { segwit: segwitPayment, taproot: taprootPayment };

/** The coin a signature on `message` spends, for an address of the test account. */
export function messageCoin(
  message: string,
  kind: keyof typeof payments,
  mode: BitcoinNetworkModes = 'mainnet'
) {
  const { address, script } = payments[kind](mode);
  if (!address) throw new Error('The test account has no such address');
  const { virtualToSpend } = createToSpendTx(createBitcoinAddress(address), message, mode);
  const parent = Uint8Array.from(virtualToSpend.toBuffer());
  const withoutParent = {
    txid: listTransaction(parent),
    index: 0,
    sequence: 0,
    witnessUtxo: { script, amount: 0n },
  };
  return { parent, withParent: { ...withoutParent, nonWitnessUtxo: parent }, withoutParent };
}

function coinAt(tx: btc.Transaction, position: number) {
  const coin = tx.getInput(position).witnessUtxo;
  if (!coin) throw new Error('The test input has no coin');
  return coin;
}

/** The request with the signatures of the test account at these positions, and final there. */
export function signedAt(tx: btc.Transaction, positions: number[]): btc.Transaction {
  const signed = btc.Transaction.fromPSBT(tx.toPSBT(), { allowUnknownInputs: true });
  for (const position of positions) {
    const isTaproot = btc.OutScript.decode(coinAt(signed, position).script).type === 'tr';
    if (isTaproot) signed.updateInput(position, { tapInternalKey: taprootKey.publicKey.slice(1) });
    signed.signIdx(isTaproot ? taprootKey.privateKey : segwitKey.privateKey, position);
    signed.finalizeIdx(position);
  }
  return signed;
}

/** The two 32-byte numbers of a DER signature that ends with its sighash type. */
function compactOf(signature: Buffer): Buffer {
  const rLength = signature[3];
  const r = signature.subarray(4, 4 + rLength);
  const s = signature.subarray(6 + rLength, signature.length - 1);
  return Buffer.concat([r, s].map(part => Buffer.concat([Buffer.alloc(32), part]).subarray(-32)));
}

/** Whether the witness at `position` is a valid signature for its coin, of type ALL or the default one. */
function isSignatureValid(
  tx: Transaction,
  position: number,
  coins: { script: Buffer; amount: number }[]
): boolean {
  const { script, amount } = coins[position];
  const program = script.subarray(2);
  const [signature, publicKey] = tx.ins[position].witness;
  if (!signature) return false;
  if (!publicKey) {
    const hash = tx.hashForWitnessV1(
      position,
      coins.map(coin => coin.script),
      coins.map(coin => coin.amount),
      Transaction.SIGHASH_DEFAULT
    );
    return signature.length === 64 && ecc.verifySchnorr(hash, program, signature);
  }
  const code = Buffer.from(`76a914${program.toString('hex')}88ac`, 'hex');
  const hash = tx.hashForWitnessV0(position, code, amount, Transaction.SIGHASH_ALL);
  return (
    crypto.hash160(publicKey).equals(program) &&
    signature[signature.length - 1] === Transaction.SIGHASH_ALL &&
    ecc.verify(hash, publicKey, compactOf(signature))
  );
}

/**
 * Whether a transaction counts as a signature on a message with valid ones at
 * `positions`: its first input spends the message, it has exactly the one
 * output, and its version is 0 or 2.
 */
export function isMessageSigned(
  tx: btc.Transaction,
  { txid }: { txid: string },
  positions: number[]
): boolean {
  const read = Transaction.fromBuffer(Buffer.from(tx.unsignedTx));
  const coins = read.ins.map((_, position) => {
    const { amount, script } = coinAt(tx, position);
    return { script: Buffer.from(script), amount: Number(amount) };
  });
  read.ins.forEach((_, position) => {
    const witness = tx.getInput(position).finalScriptWitness ?? [];
    read.setWitness(
      position,
      witness.map(item => Buffer.from(item))
    );
  });
  const [first] = read.ins;
  const [output, ...others] = read.outs;
  return (
    [0, 2].includes(read.version) &&
    bytesToHex(Uint8Array.from(first.hash).reverse()) === txid &&
    first.index === 0 &&
    others.length === 0 &&
    output.value === 0 &&
    output.script.toString('hex') === '6a' &&
    positions.every(position => isSignatureValid(read, position, coins))
  );
}

/** The message coin of somebody else's address: the parent with another output script. */
export function messageCoinOf(script: Uint8Array, message: string): Input {
  const { parent } = messageCoin(message, 'segwit');
  const theirs = Transaction.fromBuffer(Buffer.from(parent));
  theirs.outs[0].script = Buffer.from(script);
  const nonWitnessUtxo = Uint8Array.from(theirs.toBuffer());
  return {
    txid: listTransaction(nonWitnessUtxo),
    index: 0,
    nonWitnessUtxo,
    witnessUtxo: { script, amount: 0n },
  };
}
