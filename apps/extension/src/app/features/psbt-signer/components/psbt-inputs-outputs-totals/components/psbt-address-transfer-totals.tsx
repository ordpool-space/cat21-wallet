import { truncateMiddle } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the fiat half is empty when no BTC price is known.
import { formatFiat } from '@app/common/fiat-value';
import { usePsbtSignerContext } from '@app/features/psbt-signer/psbt-signer.context';
import { useCalculateBitcoinFiatValue } from '@app/query/common/market-data/market-data.hooks';

import { PsbtAddressTotalItem } from './psbt-address-total-item';

interface PsbtAddressTotalsProps {
  showNativeSegwitTotal: boolean;
  showTaprootTotal: boolean;
}
export function PsbtAddressTransferTotals({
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
          subValue={formatCurrency(calculateBitcoinFiatValue(addressNativeSegwitTotal))}
          */
          subValue={formatFiat(calculateBitcoinFiatValue(addressNativeSegwitTotal))}
          value={formatCurrency(addressNativeSegwitTotal)}
        />
      ) : null}
      {showTaprootTotal ? (
        <PsbtAddressTotalItem
          hoverLabel={addressTaproot}
          subtitle={truncateMiddle(addressTaproot)}
          /* HACK -- Cat21: no fiat value when no price is known. Upstream:
          subValue={formatCurrency(calculateBitcoinFiatValue(addressTaprootTotal))}
          */
          subValue={formatFiat(calculateBitcoinFiatValue(addressTaprootTotal))}
          value={formatCurrency(addressTaprootTotal)}
        />
      ) : null}
    </>
  );
}
