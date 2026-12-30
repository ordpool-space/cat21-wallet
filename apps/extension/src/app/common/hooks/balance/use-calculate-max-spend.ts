import { useCallback } from 'react';

import type { OwnedUtxo } from '@leather.io/models';

import { calculateMaxBitcoinSpend } from '@app/common/transactions/bitcoin/fees/calculate-max-bitcoin-spend';
/* HACK -- Cat21: rates of a limited age, as the fee options use. Upstream:
import { useBitcoinFeeRates } from '@app/query/bitcoin/fees/bitcoin-fee-rates.hooks';
*/
import { useCurrentFeeRates } from '@app/query/bitcoin/fees/current-fee-rates';

export function useCalculateMaxBitcoinSpend() {
  /* HACK -- Cat21: Upstream:
  const { data: feeRates } = useBitcoinFeeRates();
  */
  const { rates: feeRates } = useCurrentFeeRates({ enabled: true });
  const defaultFeeRate = feeRates?.standard.rate;

  return useCallback(
    (address = '', utxos: OwnedUtxo[], feeRate?: number) =>
      calculateMaxBitcoinSpend({
        address,
        utxos,
        feeRate: feeRate ?? defaultFeeRate,
      }),
    [defaultFeeRate]
  );
}
