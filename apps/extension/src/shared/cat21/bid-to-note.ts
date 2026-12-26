import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import type { TransactionToNote } from './send-order';

/**
 * A bid this wallet is about to post. The seller finishes and sends it, maybe hours
 * later. Only this wallet has signed it yet, so the signed coins are its own. The SDK
 * hands it over with their signatures in final form.
 */
export function bidToNote(psbtBase64: string): TransactionToNote {
  const bid = btc.Transaction.fromPSBT(base64.decode(psbtBase64), {
    allowUnknownInputs: true,
    allowUnknownOutputs: true,
    disableScriptCheck: true,
  });
  const inputs = Array.from({ length: bid.inputsLength }, (_, at) => bid.getInput(at));
  return {
    rawTx: hex.encode(bid.unsignedTx),
    outpoints: inputs.flatMap(({ txid, index, finalScriptWitness }) =>
      txid && finalScriptWitness?.length ? [`${hex.encode(txid)}:${index}`] : []
    ),
  };
}
