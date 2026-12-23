import { createMoney, truncateMiddle } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the fiat half is empty when no BTC price is known.
import { formatFiat } from '@app/common/fiat-value';
import { useCalculateBitcoinFiatValue } from '@app/query/common/market-data/market-data.hooks';

import type { AddressAmount } from '../../../signed-amounts';
import { PsbtAddressTotalItem } from './psbt-address-total-item';

/** One line per address with its amount, whichever way it goes. */
export function PsbtAddressAmounts({ amounts }: { amounts: AddressAmount[] }) {
  const calculateBitcoinFiatValue = useCalculateBitcoinFiatValue();
  return amounts.map(({ address, amount }) => {
    const money = createMoney(Math.abs(Number(amount)), 'BTC');
    return (
      <PsbtAddressTotalItem
        key={address}
        hoverLabel={address}
        subtitle={truncateMiddle(address)}
        subValue={formatFiat(calculateBitcoinFiatValue(money))}
        value={formatCurrency(money)}
      />
    );
  });
}
