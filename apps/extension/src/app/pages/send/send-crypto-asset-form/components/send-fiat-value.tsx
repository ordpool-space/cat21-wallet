import { useEffect, useState } from 'react';

import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { useField } from 'formik';
import { styled } from 'leather-styles/jsx';

import type { MarketData, Money } from '@leather.io/models';
/* HACK -- Cat21: the fiat value comes from `fiatValueOf`. Upstream:
import { baseCurrencyAmountInQuote, createMoneyFromDecimal, isNumber } from '@leather.io/utils';
*/
import { createMoneyFromDecimal, isNumber } from '@leather.io/utils';

/* HACK -- Cat21: Upstream:
import { formatCurrency } from '@app/common/currency-formatter';
*/
import { fiatValueOf, formatFiat } from '@app/common/fiat-value';

interface SendFiatInputProps {
  /* HACK -- Cat21: null when no price is known. Upstream:
  marketData: MarketData;
  */
  marketData: MarketData | null;
  assetSymbol?: string;
  assetDecimals?: number;
}

export function SendFiatValue({ marketData, assetSymbol = '', assetDecimals }: SendFiatInputProps) {
  const [field] = useField('amount');
  const [assetValue, setAssetValue] = useState<Money>(
    createMoneyFromDecimal(0, assetSymbol, assetDecimals)
  );

  useEffect(() => {
    let amount = Number(field.value);

    if (isNaN(amount) || !isNumber(amount) || amount < 0) {
      amount = 0;
    }

    const assetAmount = createMoneyFromDecimal(amount, assetSymbol, assetDecimals);
    setAssetValue(assetAmount);
  }, [field.value, assetSymbol, assetDecimals]);

  /* HACK -- Cat21: no fiat value when no price is known (FAMILY_UX money
     format). Upstream:
  return (
    <styled.span textStyle="body.02" color="ink.text-subdued">
      {Number(field.value) > 0 && '~'}{' '}
      {formatCurrency(baseCurrencyAmountInQuote(assetValue, marketData))}
    </styled.span>
  );
  */
  const fiat = formatFiat(fiatValueOf(assetValue, marketData));
  if (!fiat) return null;
  return (
    <styled.span
      textStyle="body.02"
      color="ink.text-subdued"
      data-testid={SendCryptoAssetSelectors.SendFiatValue}
    >
      {Number(field.value) > 0 && '~'} {fiat}
    </styled.span>
  );
}
