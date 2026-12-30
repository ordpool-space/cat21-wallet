import { captureMessage } from '@sentry/react';
import { formatSatAmount } from 'ordpool-sdk/core';

import { Money } from '@leather.io/models';
import { FormatAmountOptions, createCurrencyFormatter, isError } from '@leather.io/utils';

const currencyFormatter = createCurrencyFormatter({
  locale: 'en-US',
  onError: (error, context) => {
    const message =
      isError(error) && error.message
        ? `Currency formatter error: ${error.message}`
        : 'Currency formatter error';

    captureMessage(message, {
      level: 'warning',
      extra: context,
    });
  },
});

/** HACK -- Cat21: the sats of an amount in bitcoin, every digit of them. */
export function satsOf({ amount }: Money): bigint {
  return BigInt(amount.toFixed(0));
}

/**
 * HACK -- Cat21: bitcoin stands in sats or in BTC by the size of the amount, always with its unit
 * and every digit; the SDK decides which. The options are for other currencies.
 */
export function formatCurrency(money: Money, options?: FormatAmountOptions) {
  if (money.symbol === 'BTC') return formatSatAmount(satsOf(money));
  return currencyFormatter.formatAmount(
    {
      amount: money.amount.shiftedBy(-money.decimals).toNumber(),
      currencyCode: money.symbol,
      decimals: money.decimals,
    },
    options
  );
}
