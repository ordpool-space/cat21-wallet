import BigNumber from 'bignumber.js';

import type { Money } from '@leather.io/models';
import { createMoney, satToBtc } from '@leather.io/utils';

/* HACK -- Cat21: Upstream:
import {
  type InputData,
  filterUneconomicalUtxos,
  getSpendableAmount,
} from './coin-selection.utils';
*/
import { type InputData, planSpendAll } from './coin-selection.utils';

interface CalculateMaxSpendParams {
  recipient: string;
  utxos: InputData[];
  feeRate: number;
}

export interface CalculateMaxSpendResponse {
  spendAllFee: number;
  amount: Money;
  spendableBitcoin: BigNumber;
}
export function calculateMaxSpend({
  recipient,
  utxos,
  feeRate,
}: CalculateMaxSpendParams): CalculateMaxSpendResponse {
  if (!utxos.length)
    return {
      spendAllFee: 0,
      amount: createMoney(0, 'BTC'),
      spendableBitcoin: new BigNumber(0),
    };

  /* HACK -- Cat21: the maximum is zero whenever a transaction over these coins
     would not be built (`determineUtxosForSpendAll`). Upstream:
  const filteredUtxos = filterUneconomicalUtxos({
    utxos,
    feeRate,
    recipients: [{ address: recipient, amount: createMoney(0, 'BTC') }],
  });

  const { spendableAmount, fee } = getSpendableAmount({
    utxos: filteredUtxos,
    feeRate,
    recipients: [{ address: recipient, amount: createMoney(0, 'BTC') }],
    isSendMax: true,
  });
  */
  const { fee, spendable } = planSpendAll({
    utxos,
    feeRate,
    recipients: [{ address: recipient, amount: createMoney(0, 'BTC') }],
  });
  const spendableAmount = spendable ?? new BigNumber(0);

  return {
    /* HACK -- Cat21: Upstream:
    spendAllFee: fee,
    */
    spendAllFee: spendable ? fee : 0,
    amount: createMoney(spendableAmount, 'BTC'),
    spendableBitcoin: satToBtc(spendableAmount),
  };
}
