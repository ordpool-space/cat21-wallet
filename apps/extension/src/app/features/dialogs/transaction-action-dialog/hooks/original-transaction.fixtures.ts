import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { RawTx } from '@scure/btc-signer/script';

/** The private key 1, whose public key is the generator point: known to everybody. */
export const generatorKey = hex.decode('1'.padStart(64, '0'));
export const generatorPublicKey = hex.decode(
  '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
);
/** The payment script of that key, BIP173's example. */
export const generatorPayment = btc.p2wpkh(generatorPublicKey, btc.NETWORK);

interface SignedTransactionArgs {
  inputs: { txid: string; vout: number; value: number }[];
  outputs: { address: string; value: number }[];
  locktime?: number;
  sequence?: number;
  sighash?: number;
}

/** A transaction whose every input the generator key signed, as it is sent. */
export function signedTransaction({
  inputs,
  outputs,
  locktime = 0,
  sequence = 0xfffffffd,
  sighash = btc.SigHash.ALL,
}: SignedTransactionArgs) {
  const tx = new btc.Transaction({ lockTime: locktime });
  inputs.forEach(({ txid, vout, value }) =>
    tx.addInput({
      txid,
      index: vout,
      sequence,
      sighashType: sighash,
      witnessUtxo: { script: generatorPayment.script, amount: BigInt(value) },
    })
  );
  outputs.forEach(({ address, value }) => tx.addOutputAddress(address, BigInt(value), btc.NETWORK));
  tx.sign(generatorKey, [sighash]);
  tx.finalize();
  return { rawTx: tx.hex, txid: tx.id };
}

type RawTransaction = ReturnType<typeof RawTx.decode>;

/** The same transaction with changed parts, for one that no wallet writes. */
export function rewritten(
  rawTx: string,
  change: (tx: RawTransaction) => Partial<RawTransaction>
): string {
  const tx = RawTx.decode(hex.decode(rawTx));
  return hex.encode(RawTx.encode({ ...tx, ...change(tx) }));
}
