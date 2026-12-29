import type { TransactionInput } from '@scure/btc-signer/psbt';

import { isDefined } from '@leather.io/utils';

import { logger } from '@shared/logger';

/* HACK -- Cat21: a bigint, which keeps every digit of the amount. Upstream:
export function getBitcoinInputValue(input: TransactionInput) {
  if (isDefined(input.witnessUtxo)) return Number(input.witnessUtxo.amount);
  if (isDefined(input.nonWitnessUtxo) && isDefined(input.index))
    return Number(input.nonWitnessUtxo.outputs[input.index]?.amount);
  logger.warn('Unable to find either `witnessUtxo` or `nonWitnessUtxo` in input. Defaulting to 0');
  return 0;
} */
export function getBitcoinInputValue(input: TransactionInput): bigint {
  if (isDefined(input.witnessUtxo)) return input.witnessUtxo.amount;
  if (isDefined(input.nonWitnessUtxo) && isDefined(input.index))
    return input.nonWitnessUtxo.outputs[input.index]?.amount ?? 0n;
  logger.warn('Unable to find either `witnessUtxo` or `nonWitnessUtxo` in input. Defaulting to 0');
  return 0n;
}
