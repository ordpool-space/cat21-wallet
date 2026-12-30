import { Outlet } from 'react-router';

/* HACK -- Cat21: the coins come from `usePlainSendCoins`, so no route state
   is typed as `OwnedUtxo`. Upstream:
import type { BtcFeeType, OwnedUtxo } from '@leather.io/models';
*/
import type { BtcFeeType } from '@leather.io/models';

// HACK -- Cat21: whether the send is still for the account that is set.
import { ownerChange } from '@shared/cat21/signed-for';
import { BitcoinSendFormValues } from '@shared/models/form.model';

import { useLocationStateWithCache } from '@app/common/hooks/use-location-state';
// HACK -- Cat21: see `BtcChooseFee`.
import { useMadeFor } from '@app/common/made-for';
import { otherOwnerText } from '@app/common/nothing-signed';
/* HACK -- Cat21: with the choice, for `chooseFee`. Upstream:
import { BitcoinFeesList } from '@app/components/bitcoin-fees-list/bitcoin-fees-list';
*/
import {
  BitcoinFeesList,
  type OnChooseFeeArgs,
} from '@app/components/bitcoin-fees-list/bitcoin-fees-list';
import { useBitcoinFeesList } from '@app/components/bitcoin-fees-list/use-bitcoin-fees-list';
// HACK -- Cat21: an earlier transaction may have been sent.
import { EarlierTryNotice } from '@app/components/earlier-try-notice';
// HACK -- Cat21: why the send cannot be priced.
import { FormError } from '@app/components/form-error';
import { Content, Page } from '@app/components/layout';
// HACK -- Cat21: why nothing was signed.
import { NotSignedNotice } from '@app/components/not-signed-notice';
import { BitcoinChooseFee } from '@app/features/bitcoin-choose-fee/bitcoin-choose-fee';
import { useValidateBitcoinSpend } from '@app/features/bitcoin-choose-fee/hooks/use-validate-bitcoin-spend';
import { PageHeader } from '@app/features/container/headers/page.header';
// HACK -- Cat21: the plain send's one source of coins.
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
import { useEarlierTries } from '@app/query/bitcoin/transaction/use-earlier-tries';
// HACK -- Cat21: see `StartAgainNote` below.
import { StartAgainNote } from '@app/routes/start-again-note';
import { useAccountRequest } from '@app/services/accounts/use-account-request';

import { useSendBitcoinAssetContextState } from '../../family/bitcoin/components/send-bitcoin-asset-container';
// HACK -- Cat21: see `BtcChooseFee`.
import { useSendFormNavigate } from '../../hooks/use-send-form-navigate';
import { StartAgainNotice } from './start-again-notice';
import { useBtcChooseFee } from './use-btc-choose-fee';

// HACK -- Cat21: read apart from the coins.
function useBtcSendInRoute() {
  const isSendingMax = useLocationStateWithCache('isSendingMax') as boolean;
  const txValues = useLocationStateWithCache('values') as BitcoinSendFormValues;
  return { isSendingMax, txValues };
}

export function useBtcChooseFeeState() {
  const { isSendingMax, txValues } = useBtcSendInRoute();
  /* HACK -- Cat21: the coins come from the plain send's one source, read here,
     not from the route state. Upstream:
  const utxos = useLocationStateWithCache('utxos') as OwnedUtxo[];
  */
  const { spendable: utxos } = usePlainSendCoins();
  return { isSendingMax, txValues, utxos };
}

/* HACK -- Cat21: a send is priced and signed only for the account and the network it was
   begun with. For another one the page says so, and the way on is a new send. The routes
   of a hardware device below this page stay. */
export function BtcChooseFee() {
  const madeFor = useLocationStateWithCache<unknown>('madeFor');
  const { isSendingMax, txValues } = useBtcSendInRoute();
  const nav = useSendFormNavigate();
  if (ownerChange(madeFor, useMadeFor()) === null) return <BtcChooseFeeOfOwner />;
  return (
    <>
      <PageHeader title="Send" />
      <Content>
        <Page>
          <StartAgainNotice
            text={otherOwnerText}
            onStartAgain={() => void nav.toNewSend(isSendingMax, txValues)}
          />
          <Outlet />
        </Page>
      </Content>
    </>
  );
}

/* HACK -- Cat21: the upstream page. Upstream:
export function BtcChooseFee() {
*/
function BtcChooseFeeOfOwner() {
  /* HACK -- Cat21: the fee list is priced over the plain send's coins. Upstream:
  const { isSendingMax, txValues } = useBtcChooseFeeState();
  */
  const { isSendingMax, txValues, utxos } = useBtcChooseFeeState();
  const { selectedFeeType, setSelectedFeeType } = useSendBitcoinAssetContextState();
  // HACK -- Cat21: with the amount at a fee rate, for "send max". Upstream:
  // const { amountAsMoney, previewTransaction } = useBtcChooseFee();
  const { amountAsMoney, amountAtRate, previewTransaction, notSigned, closeNotSigned } =
    useBtcChooseFee();
  const account = useAccountRequest();

  /* HACK -- Cat21: with why the send cannot be priced, shown above the fees. Upstream:
  const { feesList, isLoading } = useBitcoinFeesList({
  */
  const {
    feesList,
    isLoading,
    error: pricingError,
    highRate,
    areRatesUnknown,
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

  // HACK -- Cat21: choosing a fee signs, so it waits for what an earlier transaction asks for.
  const earlierPayment = useEarlierTries({
    recipients: [txValues.recipient],
    next: 'payment',
    isPaused: false,
  });
  async function chooseFee(args: OnChooseFeeArgs) {
    if (earlierPayment.holdsSend) return;
    earlierPayment.spendTick();
    await previewTransaction(args);
  }

  return (
    <>
      <PageHeader title="Send" />
      <Content>
        <Page>
          {/* HACK -- Cat21: why a send that was reviewed starts again here. */}
          <StartAgainNote />
          {/* HACK -- Cat21: a send that cannot be priced says why. */}
          {pricingError ? <FormError text={pricingError} /> : null}
          <NotSignedNotice text={notSigned} onClose={closeNotSigned} />
          {/* HACK -- Cat21: an earlier transaction may have been sent. */}
          <EarlierTryNotice earlier={earlierPayment} next="payment" />
          <BitcoinChooseFee
            amount={amountAsMoney}
            // HACK -- Cat21: the amount follows the chosen rate of a "send max".
            amountAtRate={feeRate => amountAtRate(feeRate ?? undefined)}
            selectedFeeRate={
              feesList.find(({ label }) => label === selectedFeeType)?.feeRate ?? null
            }
            /* HACK -- Cat21: without the network's rates the options say so. Upstream:
            defaultToCustomFee={!feesList.length}
            */
            defaultToCustomFee={!feesList.length && !areRatesUnknown}
            feesList={
              <BitcoinFeesList
                // HACK -- Cat21: no option without the network's rates.
                areRatesUnknown={areRatesUnknown}
                feesList={feesList}
                isLoading={isLoading}
                onChooseFee={chooseFee}
                onSetSelectedFeeType={(value: BtcFeeType | null) => setSelectedFeeType(value)}
                onValidateBitcoinSpend={onValidateBitcoinAmountSpend}
                selectedFeeType={selectedFeeType}
              />
            }
            isLoading={isLoading}
            isSendingMax={isSendingMax}
            onChooseFee={chooseFee}
            onValidateBitcoinSpend={onValidateBitcoinAmountSpend}
            onSetSelectedFeeType={(value: BtcFeeType | null) => setSelectedFeeType(value)}
            recipients={recipients}
            recommendedFeeRate={recommendedFeeRate}
            showError={showInsufficientBalanceError}
            /* HACK -- Cat21: the network's high rate, also when the coins do not
               cover the high option. Upstream:
            maxRecommendedFeeRate={feesList[0]?.feeRate}
            */
            highFeeRate={highRate}
            // HACK -- Cat21: no fee can be chosen while that waits for its tick.
            inert={earlierPayment.holdsSend}
            opacity={earlierPayment.holdsSend ? 0.5 : 1}
          />
          <Outlet />
        </Page>
      </Content>
    </>
  );
}
