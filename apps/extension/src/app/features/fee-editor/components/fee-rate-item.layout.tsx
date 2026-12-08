/* HACK -- Cat21: roundFeeRate for the fee rate shown. */
import { roundFeeRate } from 'ordpool-sdk/core';

import type { CryptoCurrency, MarketData } from '@leather.io/models';
import { ItemLayout } from '@leather.io/ui';
import { baseCurrencyAmountInQuote, capitalize, createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';

import type { Fee } from '../fee-editor.context';
import { FeeItemIcon } from './fee-item-icon';

const feeSymbolToFractionalUnitMap: Record<CryptoCurrency, string> = {
  BTC: 'sats',
  STX: 'uSTX',
};

interface FeeRateItemLayoutProps {
  fee: Fee;
  marketData: MarketData;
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
      titleRight={txFee ? formatCurrency(txFee, { preset: 'pad-decimals' }) : 'N/A'}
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
      captionRight={
        txFee
          ? `${shownFeeRate} ${feeSymbolToFractionalUnitMap[txFee.symbol]}/vB | ${formatCurrency(
              baseCurrencyAmountInQuote(
                createMoney(Math.ceil(txFee.amount.toNumber()), txFee.symbol),
                marketData
              )
            )}`
          : null
      }
    />
  );
}
