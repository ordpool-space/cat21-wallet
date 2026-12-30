import { truncateMiddle } from '@leather.io/utils';

import { useAmountText } from '../../../hooks/use-amount-text';
import type { AddressAmount } from '../../../signed-amounts';
import { PsbtAddressTotalItem } from './psbt-address-total-item';

/** One line per address with its amount, whichever way it goes. */
export function PsbtAddressAmounts({ amounts }: { amounts: AddressAmount[] }) {
  const amountText = useAmountText();
  return amounts.map(({ address, amount }) => (
    <PsbtAddressTotalItem
      key={address}
      hoverLabel={address}
      subtitle={truncateMiddle(address)}
      value={amountText(amount < 0n ? -amount : amount)}
    />
  ));
}
