import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

/**
 * A transaction as it goes to the network: one input, one P2WPKH output of
 * 546 sats. The signature is filler, since what reads it here only decodes it.
 */
const signed = btc.RawTx.encode({
  version: 2,
  segwitFlag: true,
  inputs: [
    {
      txid: hex.decode('ab'.repeat(32)),
      index: 0,
      finalScriptSig: new Uint8Array(),
      sequence: 0xfffffffd,
    },
  ],
  outputs: [{ amount: 546n, script: hex.decode(`0014${'11'.repeat(20)}`) }],
  witnesses: [[new Uint8Array(64).fill(7), new Uint8Array(33).fill(2)]],
  lockTime: 21,
});

export const SIGNED_TX = { hex: hex.encode(signed) };
