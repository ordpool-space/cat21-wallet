import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

import type { InputOnNetwork, PsbtSigningPlan, UnknownFee } from './psbt-signing.types';
import { type ScopedInput, isEveryCoinFixed, isTransactionFixed } from './signature-scope';

export const unknownFeeCopy = {
  consent: 'I confirm although the fee could not be checked.',
  known: 'The fee is known now. Check it and approve again.',
  named: (amount: string) => `Fee according to the request: ${amount}`,
};

/**
 * What the coins and outputs of a request leave for the fee, or `null` where
 * that figure can be another one in the end. Every signature has to be a
 * taproot one that fixes the whole transaction: it commits to the amounts and
 * scripts of all inputs, so it is invalid when the request names a wrong one
 * (BIP 341, "Common signature message"), through the key and through a leaf.
 * SINGLE leaves the other outputs open, and with them the fee. Each signature
 * stands for itself, so one that leaves something open is enough. Outputs above
 * the inputs leave no fee.
 */
export function feeNamedByRequest(
  signed: (ScopedInput & { script: Uint8Array })[],
  inputAmounts: bigint[],
  outputAmounts: bigint[]
): bigint | null {
  const isFixed =
    signed.length > 0 &&
    signed.every(input => isEveryCoinFixed(input) && isTransactionFixed(input));
  const spent = inputAmounts.reduce((sum, amount) => sum + amount, 0n);
  const paid = outputAmounts.reduce((sum, amount) => sum + amount, 0n);
  return isFixed && spent >= paid ? spent - paid : null;
}

interface UnknownFeeArgs {
  /** The request as it was sent. */
  psbtHex: string;
  plan: PsbtSigningPlan;
  networkInputs: InputOnNetwork[];
  outputAmounts: bigint[];
}

/**
 * Why the fee of a request is not checked, or `null` when it is: every coin is
 * known to the network, or proven by the transaction the request carries. The
 * token names this very request, reason and coins, so that a tick is for them
 * only.
 */
export function unknownFeeOf({
  psbtHex,
  plan: { coins, targets },
  networkInputs,
  outputAmounts,
}: UnknownFeeArgs): UnknownFee | null {
  const unknown = networkInputs.flatMap(({ coin, index, outpoint }) =>
    typeof coin === 'string' && !coins[index].isProven ? [{ outpoint, coin }] : []
  );
  if (unknown.length === 0) return null;
  const why = unknown.some(({ coin }) => coin === 'not-checked')
    ? 'coin-not-checked'
    : 'coin-unknown';
  const signed = targets.map(({ outpoint, position }) => [position, outpoint]);
  return {
    why,
    named: feeNamedByRequest(
      targets,
      coins.map(({ amount }) => amount),
      outputAmounts
    ),
    token: bytesToHex(sha256(utf8ToBytes(JSON.stringify(['fee', psbtHex, signed, why, unknown])))),
  };
}
