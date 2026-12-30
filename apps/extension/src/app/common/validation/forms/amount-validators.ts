import BigNumber from 'bignumber.js';
import * as yup from 'yup';

import type { OwnedUtxo } from '@leather.io/models';
import { btcToSat, satToBtc } from '@leather.io/utils';

import { FormErrorMessages } from '@shared/error-messages';

const minSpendAmountInSats = 546;

interface BtcInsufficientBalanceValidatorArgs {
  calcMaxSpend(
    recipient: string,
    utxos: OwnedUtxo[]
  ): {
    spendableBitcoin: BigNumber;
  };
  recipient: string;
  utxos: OwnedUtxo[];
  // HACK -- Cat21: what it says of an amount in BTC, `FormErrorMessages.InsufficientFunds` without one.
  messageFor?(amount: BigNumber): string;
}
export function btcInsufficientBalanceValidator({
  calcMaxSpend,
  recipient,
  utxos,
  messageFor = () => FormErrorMessages.InsufficientFunds,
}: BtcInsufficientBalanceValidatorArgs) {
  return yup
    .number()
    .typeError(FormErrorMessages.MustBeNumber)
    .test({
      message: FormErrorMessages.InsufficientFunds,
      test(value) {
        if (!value) return false;
        const maxSpend = calcMaxSpend(recipient, utxos);
        if (!maxSpend) return false;
        const desiredSpend = new BigNumber(value);
        /* HACK -- Cat21: with the words for this amount. Upstream:
        if (desiredSpend.isGreaterThan(maxSpend.spendableBitcoin)) return false;
        */
        if (desiredSpend.isGreaterThan(maxSpend.spendableBitcoin)) {
          return this.createError({ message: messageFor(desiredSpend) });
        }
        return true;
      },
    });
}

export function btcMinimumSpendValidator() {
  return yup
    .number()
    .typeError(FormErrorMessages.MustBeNumber)
    .test({
      // HACK -- Cat21: in the unit of the field. Upstream:
      // message: `Minimum is ${satToBtc(minSpendAmountInSats)}`,
      message: `Minimum is ${satToBtc(minSpendAmountInSats)} BTC`,
      test(value) {
        if (!value) return false;
        const desiredSpend = btcToSat(value);
        if (desiredSpend.isLessThan(minSpendAmountInSats)) return false;
        return true;
      },
    });
}
