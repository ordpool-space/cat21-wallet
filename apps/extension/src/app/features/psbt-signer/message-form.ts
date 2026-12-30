import { bytesToHex } from '@noble/hashes/utils';
import type { TransactionInput, TransactionOutput } from '@scure/btc-signer/psbt';

import type { ParentTransaction } from './parent-transaction';

/**
 * BIP 322 gives a signature on a message the form of a transaction. The wallet
 * makes one only where the text is on screen, in `signMessage`; what a request
 * for a transaction must not look like is told here (BIP 322, "Full" and
 * "Verification Process",
 * https://github.com/bitcoin/bips/blob/master/bip-0322.mediawiki).
 */

/** OP_RETURN alone, without data. */
const bareReturnScript = '6a';
/** The outpoint 000…000:0xffffffff, which no transaction has. */
const noTxid = '00'.repeat(32);
const noIndex = 0xffffffff;
/** OP_0 and a push of 32 bytes (0x20): the hash of the message. */
const messageHashScript = /^0020[0-9a-f]{64}$/u;

/** Whether an output is the one of a signed message: 0 sats to OP_RETURN alone. */
export function isMessageOutput({ amount, script }: TransactionOutput): boolean {
  return amount === 0n && script !== undefined && bytesToHex(script) === bareReturnScript;
}

/**
 * Whether a transaction is the one that carries the hash of a message
 * (`to_spend`). A coinbase has the same outpoint, but its script starts with
 * the block height (BIP 34) and its version is not 0.
 */
function isMessageParent({ inputs, outputs, version }: ParentTransaction): boolean {
  const [input] = inputs;
  const [output] = outputs;
  return (
    version === 0 &&
    inputs.length === 1 &&
    outputs.length === 1 &&
    output.amount === 0n &&
    input.index === noIndex &&
    bytesToHex(input.txid) === noTxid &&
    messageHashScript.test(bytesToHex(input.finalScriptSig))
  );
}

/**
 * Whether an input carries a message: the hash of one, in the transaction its
 * coin comes from, or the text of one, in the PSBT field 0x09 of a proof of
 * reserves (`PSBT_IN_POR_COMMITMENT`, an empty text included; BIP 127,
 * https://github.com/bitcoin/bips/blob/master/bip-0127.mediawiki).
 */
export function isMessageInput({ nonWitnessUtxo, porCommitment }: TransactionInput): boolean {
  return porCommitment !== undefined || (!!nonWitnessUtxo && isMessageParent(nonWitnessUtxo));
}
