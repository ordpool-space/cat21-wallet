import { useRef, useState } from 'react';

import type BigNumber from 'bignumber.js';
import { FormikHelpers, FormikProps } from 'formik';
import * as yup from 'yup';

import { bitcoinNetworkModeToCoreNetworkMode } from '@leather.io/bitcoin';
// HACK -- Cat21: types the known balance `BtcSendForm` hands in.
import type { BtcBalance } from '@leather.io/models';

import { FormErrorMessages } from '@shared/error-messages';
import {
  btcAddressNetworkValidator,
  btcAddressValidator,
  nonEmptyStringValidator,
} from '@shared/forms/address-validators';
import { BitcoinSendFormValues } from '@shared/models/form.model';

import { formatPrecisionError } from '@app/common/error-formatters';
import { useOnMount } from '@app/common/hooks/use-on-mount';
import {
  btcInsufficientBalanceValidator,
  btcMinimumSpendValidator,
} from '@app/common/validation/forms/amount-validators';
import { complianceValidator } from '@app/common/validation/forms/compliance-validators';
import {
  btcAmountPrecisionValidator,
  btcAmountTextValidator,
  currencyAmountValidator,
} from '@app/common/validation/forms/currency-validators';
// HACK -- Cat21: the plain send's one source of coins.
import { notEnoughText } from '@app/features/plain-send-coins/not-enough-text';
import { withHeldCoins } from '@app/features/plain-send-coins/plain-send-fees';
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
import { useUpdatePersistedSendFormValues } from '@app/features/popup-send-form-restoration/use-update-persisted-send-form-values';
/* HACK -- Cat21: the balance comes in as a known one (`BtcSendForm`). Upstream:
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { useCalculateMaxBitcoinSpend } from '../../../../../common/hooks/balance/use-calculate-max-spend';
import { useSendFormNavigate } from '../../hooks/use-send-form-navigate';
// HACK -- Cat21: see its use below.
import { useSendFormRouteState } from '../../hooks/use-send-form-route-state';

/* HACK -- Cat21: takes the account balance, which `BtcSendForm` has read as
   known; the form never runs against an unread one. Upstream:
export function useBtcSendForm() {
*/
export function useBtcSendForm(balance: BtcBalance) {
  // HACK -- Cat21: a form that comes back after an unlock sends all again. Upstream: useState(false)
  const [isSendingMax, setIsSendingMax] = useState(useSendFormRouteState().isSendingMax === true);
  const formRef = useRef<FormikProps<BitcoinSendFormValues>>(null);
  const currentNetwork = useCurrentNetwork();
  /* HACK -- Cat21: the coins come from `usePlainSendCoins`; the account set is
     still read afresh for the balance. Upstream:
  const { utxos, refetchUtxos } = useCurrentUtxos();
  */
  const { refetchUtxos } = useCurrentUtxos();
  const sendCoins = usePlainSendCoins();
  /* HACK -- Cat21: Upstream:
  const { btc: balance } = useCurrentBtcBalanceWithFallback();
  */
  const sendFormNavigate = useSendFormNavigate();
  const calcMaxSpend = useCalculateMaxBitcoinSpend();
  const { onFormStateChange } = useUpdatePersistedSendFormValues(isSendingMax);

  // HACK -- Cat21: why the coins are not enough for this amount in BTC.
  function notEnoughFor(amount: BigNumber): string {
    if (!sendCoins.held) return FormErrorMessages.InsufficientFunds;
    const recipient = formRef.current?.values.recipient ?? '';
    const { spendableBitcoin } = calcMaxSpend(recipient, withHeldCoins(sendCoins));
    const isCoveredWithHeld = !amount.isGreaterThan(spendableBitcoin);
    return notEnoughText(
      isCoveredWithHeld ? sendCoins.held : null,
      FormErrorMessages.InsufficientFunds
    );
  }

  // Forcing a refetch to ensure UTXOs are fresh
  useOnMount(() => {
    void refetchUtxos();
    // HACK -- Cat21: the payment coins the send spends, read afresh too.
    void sendCoins.refetchCoins();
  });

  return {
    balance,
    calcMaxSpend,
    currentNetwork,
    formRef,
    isSendingMax,
    onFormStateChange,
    onSetIsSendingMax(value: boolean) {
      setIsSendingMax(value);
    },
    /* HACK -- Cat21: the plain send's coins in place of the account set. Upstream:
    utxos,
    */
    sendCoins,
    validationSchema: yup.object({
      // HACK -- Cat21: over the amount the text says (`btcAmountTextValidator`).
      amount: btcAmountTextValidator(
        yup
          .number()
          .concat(btcMinimumSpendValidator())
          .concat(btcAmountPrecisionValidator(formatPrecisionError(balance.availableBalance)))
          .concat(currencyAmountValidator())
          .concat(
            btcInsufficientBalanceValidator({
              calcMaxSpend,
              // TODO: investigate yup features for cross-field validation
              // to prevent need to access form via ref
              recipient: formRef.current?.values.recipient ?? '',
              /* HACK -- Cat21: only the coins a plain send may spend. Upstream:
            utxos: utxos.available,
            */
              utxos: sendCoins.spendable,
              // HACK -- Cat21: why they are not enough, when the wallet knows.
              messageFor: notEnoughFor,
            })
          ),
        formatPrecisionError(balance.availableBalance)
      ),
      recipient: nonEmptyStringValidator()
        .concat(btcAddressValidator())
        .concat(btcAddressNetworkValidator(currentNetwork.chain.bitcoin.mode))
        .concat(
          complianceValidator(
            btcAddressValidator(),
            bitcoinNetworkModeToCoreNetworkMode(currentNetwork.chain.bitcoin.mode)
          )
        ),
    }),

    async chooseTransactionFee(
      values: BitcoinSendFormValues,
      formikHelpers: FormikHelpers<BitcoinSendFormValues>
    ) {
      // Validate and check high fee warning first
      await formikHelpers.validateForm();
      /* HACK -- Cat21: no fee step while the coins are not settled (the CTA is
         held, `plainSendCta`), and only the coins a plain send may spend.
         Upstream:
      void sendFormNavigate.toChooseTransactionFee(isSendingMax, utxos.available, values);
      */
      if (sendCoins.status !== 'ready') return;
      void sendFormNavigate.toChooseTransactionFee(isSendingMax, sendCoins.spendable, values);
    },
  };
}
