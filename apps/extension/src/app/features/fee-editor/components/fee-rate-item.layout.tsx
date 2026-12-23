import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { styled } from 'leather-styles/jsx';
/* HACK -- Cat21: roundFeeRate for the fee rate shown. */
import { roundFeeRate } from 'ordpool-sdk/core';

/* HACK -- Cat21: `Money` types the caption helper. Upstream:
import type { CryptoCurrency, MarketData } from '@leather.io/models';
*/
import type { CryptoCurrency, MarketData, Money } from '@leather.io/models';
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

const feeSymbolToFractionalUnitMap: Record<CryptoCurrency, string> = {
  BTC: 'sats',
  STX: 'uSTX',
};

/* HACK -- Cat21: the rate, and after a vertical bar the fee's fiat value,
   which is left out when no price is known. */
function feeRateCaption(feeRate: number | undefined, txFee: Money, marketData: MarketData | null) {
  const rate = `${feeRate} ${feeSymbolToFractionalUnitMap[txFee.symbol]}/vB`;
  const fiat = formatFiat(
    fiatValueOf(createMoney(Math.ceil(txFee.amount.toNumber()), txFee.symbol), marketData)
  );
  return [
    <span key="rate" data-testid={SharedComponentsSelectors.FeeRateItemRate}>
      {rate}
    </span>,
    fiat ? ` | ${fiat}` : null,
  ];
}

interface FeeRateItemLayoutProps {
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
export function FeeRateItemLayout({ fee, marketData, showChevron }: FeeRateItemLayoutProps) {
  const { priority, feeRate, txFee, time } = fee;
  /* HACK -- Cat21: the rate as shown, at most two decimals (SDK `roundFeeRate`). */
  const shownFeeRate = feeRate === undefined ? undefined : roundFeeRate(feeRate);

  return (
    <ItemLayout
      img={<FeeItemIcon priority={fee.priority} />}
      showChevron={showChevron}
      titleLeft={capitalize(priority)}
      captionLeft={time}
      /* HACK -- Cat21: the fee with its test id. Upstream:
      titleRight={txFee ? formatCurrency(txFee, { preset: 'pad-decimals' }) : 'N/A'}
      */
      titleRight={
        <styled.span textStyle="label.02" data-testid={SharedComponentsSelectors.FeeRateItemAmount}>
          {txFee ? formatCurrency(txFee, { preset: 'pad-decimals' }) : 'N/A'}
        </styled.span>
      }
      /* HACK -- Cat21: the rate at most two decimals, rounded half up (SDK
         `roundFeeRate`), and a vertical bar between rate and value. Upstream:
      captionRight={
        txFee
          ? `${feeRate} ${feeSymbolToFractionalUnitMap[txFee.symbol]}/vB · ${formatCurrency(
              baseCurrencyAmountInQuote(
                createMoney(Math.ceil(txFee.amount.toNumber()), txFee.symbol),
                marketData
              )
            )}`
          : null
      }
      */
      captionRight={txFee ? feeRateCaption(shownFeeRate, txFee, marketData) : null}
    />
  );
}
