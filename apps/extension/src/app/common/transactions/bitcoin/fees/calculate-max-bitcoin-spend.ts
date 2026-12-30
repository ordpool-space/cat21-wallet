import BigNumber from 'bignumber.js';

/* HACK -- Cat21: Upstream:
import { filterUneconomicalUtxos, getSpendableAmount } from '@leather.io/bitcoin';
*/
import { planSpendAll } from '@leather.io/bitcoin';
import type { OwnedUtxo } from '@leather.io/models';
import { createMoney, satToBtc } from '@leather.io/utils';

interface CalculateMaxBitcoinSpend {
  address: string;
  utxos: OwnedUtxo[];
  feeRate?: number;
}

export function calculateMaxBitcoinSpend({ address, utxos, feeRate }: CalculateMaxBitcoinSpend) {
  if (!utxos.length || !feeRate)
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
    recipients: [{ address, amount: createMoney(0, 'BTC') }],
  });

  const { spendableAmount, fee } = getSpendableAmount({
    utxos: filteredUtxos,
    feeRate,
    recipients: [{ address, amount: createMoney(0, 'BTC') }],
    isSendMax: true,
  });
  */
  const { fee, spendable } = planSpendAll({
    utxos,
    feeRate,
    recipients: [{ address, amount: createMoney(0, 'BTC') }],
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
