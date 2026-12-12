import { truncateMiddle } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the fiat half is empty when no BTC price is known.
import { formatFiat } from '@app/common/fiat-value';
import { removeMinusSign } from '@app/common/utils';
import { usePsbtSignerContext } from '@app/features/psbt-signer/psbt-signer.context';
import { useCalculateBitcoinFiatValue } from '@app/query/common/market-data/market-data.hooks';

import { PsbtAddressTotalItem } from './psbt-address-total-item';

interface PsbtAddressTotalsProps {
  showNativeSegwitTotal: boolean;
  showTaprootTotal: boolean;
}
export function PsbtAddressReceiveTotals({
  showNativeSegwitTotal,
  showTaprootTotal,
}: PsbtAddressTotalsProps) {
  const { addressNativeSegwit, addressNativeSegwitTotal, addressTaproot, addressTaprootTotal } =
    usePsbtSignerContext();
  const calculateBitcoinFiatValue = useCalculateBitcoinFiatValue();

  return (
    <>
      {showNativeSegwitTotal ? (
        <PsbtAddressTotalItem
          hoverLabel={addressNativeSegwit}
          subtitle={truncateMiddle(addressNativeSegwit)}
          /* HACK -- Cat21: no fiat value when no price is known. Upstream:
          subValue={removeMinusSign(
            formatCurrency(calculateBitcoinFiatValue(addressNativeSegwitTotal))
          )}
          */
          subValue={removeMinusSign(
            formatFiat(calculateBitcoinFiatValue(addressNativeSegwitTotal))
          )}
          value={removeMinusSign(formatCurrency(addressNativeSegwitTotal))}
        />
      ) : null}
      {showTaprootTotal ? (
        <PsbtAddressTotalItem
          hoverLabel={addressTaproot}
          subtitle={truncateMiddle(addressTaproot)}
          /* HACK -- Cat21: no fiat value when no price is known. Upstream:
          subValue={removeMinusSign(formatCurrency(calculateBitcoinFiatValue(addressTaprootTotal)))}
          */
          subValue={removeMinusSign(formatFiat(calculateBitcoinFiatValue(addressTaprootTotal)))}
          value={removeMinusSign(formatCurrency(addressTaprootTotal))}
        />
      ) : null}
    </>
  );
}
