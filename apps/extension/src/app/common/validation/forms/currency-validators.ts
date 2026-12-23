import * as yup from 'yup';

import { BTC_DECIMALS, STX_DECIMALS } from '@leather.io/constants';
import { countDecimals, isNumber } from '@leather.io/utils';

import { FormErrorMessages } from '@shared/error-messages';

// HACK -- Cat21: the text of the BTC amount field.
import { parseDecimalInput } from '@app/common/decimal-input';

export function currencyAmountValidator() {
  return yup
    .number()
    .positive(FormErrorMessages.MustBePositive)
    .typeError('Currency must be a number');
}

function currencyPrecisionValidatorFactory(precision: number, errorMessage: string) {
  return yup
    .number()
    .required(FormErrorMessages.AmountRequired)
    .typeError(FormErrorMessages.MustBeNumber)
    .test({
      message: errorMessage,
      test(value: unknown) {
        if (!isNumber(value)) return false;
        return countDecimals(value) <= precision;
      },
    });
}

export function btcAmountPrecisionValidator(errorMsg: string) {
  return currencyPrecisionValidatorFactory(BTC_DECIMALS, errorMsg);
}

/* HACK -- Cat21: under the BTC amount field when its text is no amount. */
const BTC_AMOUNT_NOT_A_NUMBER = 'Enter the amount in BTC with a point, for example 0.5.';

/**
 * HACK -- Cat21: `schema` over the BTC amount the field's text says, and over
 * nothing else: yup alone reads "21 000", "0x10" and "1e-3" as numbers. The
 * decimals are counted in the text, so an amount is taken as typed or refused,
 * never rounded.
 */
export function btcAmountTextValidator(schema: yup.NumberSchema, tooPrecise: string) {
  return schema
    .transform((value: number, typed: unknown) =>
      typeof typed === 'string' ? Number(parseDecimalInput(typed) ?? NaN) : value
    )
    .typeError(BTC_AMOUNT_NOT_A_NUMBER)
    .test({
      message: tooPrecise,
      test(_value, { originalValue }: yup.TestContext & { originalValue?: unknown }) {
        const decimals =
          String(originalValue ?? '')
            .trim()
            .split('.')[1] ?? '';
        return decimals.length <= BTC_DECIMALS;
      },
    });
}

export function stxAmountPrecisionValidator(errorMsg: string) {
  return currencyPrecisionValidatorFactory(STX_DECIMALS, errorMsg);
}
