import { Outlet } from 'react-router';

/* HACK -- Cat21: the coins come from `usePlainSendCoins`, so no route state
   is typed as `OwnedUtxo`. Upstream:
import type { BtcFeeType, OwnedUtxo } from '@leather.io/models';
*/
import type { BtcFeeType } from '@leather.io/models';

import { BitcoinSendFormValues } from '@shared/models/form.model';

import { useLocationStateWithCache } from '@app/common/hooks/use-location-state';
import { BitcoinFeesList } from '@app/components/bitcoin-fees-list/bitcoin-fees-list';
import { useBitcoinFeesList } from '@app/components/bitcoin-fees-list/use-bitcoin-fees-list';
// HACK -- Cat21: why the send cannot be priced.
import { FormError } from '@app/components/form-error';
import { Content, Page } from '@app/components/layout';
import { BitcoinChooseFee } from '@app/features/bitcoin-choose-fee/bitcoin-choose-fee';
import { useValidateBitcoinSpend } from '@app/features/bitcoin-choose-fee/hooks/use-validate-bitcoin-spend';
import { PageHeader } from '@app/features/container/headers/page.header';
// HACK -- Cat21: the plain send's one source of coins.
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
import { useAccountRequest } from '@app/services/accounts/use-account-request';

import { useSendBitcoinAssetContextState } from '../../family/bitcoin/components/send-bitcoin-asset-container';
import { useBtcChooseFee } from './use-btc-choose-fee';

export function useBtcChooseFeeState() {
  const isSendingMax = useLocationStateWithCache('isSendingMax') as boolean;
  const txValues = useLocationStateWithCache('values') as BitcoinSendFormValues;
  /* HACK -- Cat21: the coins come from the plain send's one source, read here,
     not from the route state. Upstream:
  const utxos = useLocationStateWithCache('utxos') as OwnedUtxo[];
  */
  const { spendable: utxos } = usePlainSendCoins();
  return { isSendingMax, txValues, utxos };
}

export function BtcChooseFee() {
  /* HACK -- Cat21: the fee list is priced over the plain send's coins. Upstream:
  const { isSendingMax, txValues } = useBtcChooseFeeState();
  */
  const { isSendingMax, txValues, utxos } = useBtcChooseFeeState();
  const { selectedFeeType, setSelectedFeeType } = useSendBitcoinAssetContextState();
  const { amountAsMoney, previewTransaction } = useBtcChooseFee();
  const account = useAccountRequest();

  /* HACK -- Cat21: with why the send cannot be priced, shown above the fees. Upstream:
  const { feesList, isLoading } = useBitcoinFeesList({
  */
  const {
    feesList,
    isLoading,
    error: pricingError,
  } = useBitcoinFeesList({
    account,
    amount: amountAsMoney,
    isSendingMax,
    recipient: txValues.recipient,
    // HACK -- Cat21: the coins the options are priced over.
    utxos,
  });

  const recipients = [
    {
      address: txValues.recipient,
      amount: amountAsMoney,
    },
  ];

  const recommendedFeeRate = feesList[1]?.feeRate.toString() || '';

  const { showInsufficientBalanceError, onValidateBitcoinAmountSpend } = useValidateBitcoinSpend(
    amountAsMoney,
    isSendingMax
  );

  return (
    <>
      <PageHeader title="Send" />
      <Content>
        <Page>
          {/* HACK -- Cat21: a send that cannot be priced says why. */}
          {pricingError ? <FormError text={pricingError} /> : null}
          <BitcoinChooseFee
            amount={amountAsMoney}
            defaultToCustomFee={!feesList.length}
            feesList={
              <BitcoinFeesList
                feesList={feesList}
                isLoading={isLoading}
                onChooseFee={previewTransaction}
                onSetSelectedFeeType={(value: BtcFeeType | null) => setSelectedFeeType(value)}
                onValidateBitcoinSpend={onValidateBitcoinAmountSpend}
                selectedFeeType={selectedFeeType}
              />
            }
            isLoading={isLoading}
            isSendingMax={isSendingMax}
            onChooseFee={previewTransaction}
            onValidateBitcoinSpend={onValidateBitcoinAmountSpend}
            onSetSelectedFeeType={(value: BtcFeeType | null) => setSelectedFeeType(value)}
            recipients={recipients}
            recommendedFeeRate={recommendedFeeRate}
            showError={showInsufficientBalanceError}
            maxRecommendedFeeRate={feesList[0]?.feeRate}
          />
          <Outlet />
        </Page>
      </Content>
    </>
  );
}
