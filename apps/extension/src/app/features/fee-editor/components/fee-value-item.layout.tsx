import type { MarketData } from '@leather.io/models';
import { ItemLayout } from '@leather.io/ui';
/* HACK -- Cat21: the fiat value comes from `fiatValueOf`. Upstream:
import { baseCurrencyAmountInQuote, capitalize, createMoney } from '@leather.io/utils';
*/
import { capitalize, createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { fiatValueOf, formatFiat } from '@app/common/fiat-value';

// HACK -- Cat21: `SelectedFee` for `Fee`.
import type { SelectedFee } from '../fee-editor.context';
import { FeeItemIcon } from './fee-item-icon';

interface FeeValueItemLayoutProps {
  /* HACK -- Cat21: "N/A" without its fee. Upstream:
  fee: Fee;
  */
  fee: SelectedFee;
  /* HACK -- Cat21: null when no price is known. Upstream:
  marketData: MarketData;
  */
  marketData: MarketData | null;
  showChevron?: boolean;
}
export function FeeValueItemLayout({ fee, marketData, showChevron }: FeeValueItemLayoutProps) {
  const { priority, txFee, time } = fee;

  return (
    <ItemLayout
      img={<FeeItemIcon priority={fee.priority} />}
      showChevron={showChevron}
      titleLeft={capitalize(priority)}
      captionLeft={time}
      titleRight={txFee ? formatCurrency(txFee) : 'N/A'}
      /* HACK -- Cat21: no caption when no price is known. Upstream:
      captionRight={
        txFee
          ? `${formatCurrency(
              baseCurrencyAmountInQuote(
                createMoney(Math.ceil(txFee.amount.toNumber()), txFee.symbol),
                marketData
              )
            )}`
          : null
      }
      */
      captionRight={
        txFee
          ? formatFiat(
              fiatValueOf(createMoney(Math.ceil(txFee.amount.toNumber()), txFee.symbol), marketData)
            ) || null
          : null
      }
    />
  );
}
