import type * as btc from '@scure/btc-signer';

import {
  isSignedBefore,
  refusalOfExistingSignatures,
} from '@app/features/psbt-signer/existing-signature';

/**
 * Whether the wallet counts an input as signed by itself, as a request is
 * planned; throws the sentence it is refused with for the signature it carries.
 */
export function carriesOwnSignature(
  tx: btc.Transaction,
  position: number,
  keys: Parameters<typeof isSignedBefore>[1]
): boolean {
  const refusal = refusalOfExistingSignatures(tx, [position], keys);
  if (refusal !== null) throw new Error(refusal);
  return isSignedBefore(tx.getInput(position), keys);
}
