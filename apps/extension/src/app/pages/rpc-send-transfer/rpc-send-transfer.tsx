import { useMemo } from 'react';

import { EndOfRequestSelectors } from '@tests/selectors/requests.selectors';
// HACK -- Cat21: with `styled` for "Try again".
import { Box, styled } from 'leather-styles/jsx';

import { Approver, BtcAvatarIcon } from '@leather.io/ui';
/* HACK -- Cat21: the fiat value comes from `fiatValueOf`. Upstream:
import { baseCurrencyAmountInQuote, sumMoney } from '@leather.io/utils';
*/
import { sumMoney } from '@leather.io/utils';

import { analytics } from '@shared/utils/analytics';

/* HACK -- Cat21: the total's text comes from `totalSpendText`. Upstream:
import { formatCurrency } from '@app/common/currency-formatter';
*/
import { focusTabAndWindow } from '@app/common/focus-tab';
import { useConvertCryptoCurrencyToFiatAmount } from '@app/common/hooks/use-convert-to-fiat-amount';
import { AccountBitcoinAddress } from '@app/components/account/account-bitcoin-address';
// HACK -- Cat21: why "Approve" is off.
import { feeRatesUnknown } from '@app/components/bitcoin-custom-fee/custom-fee-rate';
// HACK -- Cat21: which part of the fee is change.
import { DroppedChangeLine } from '@app/components/dropped-change-line';
// HACK -- Cat21: an earlier transaction may have been sent.
import { EarlierTryNotice } from '@app/components/earlier-try-notice';
import { FormError } from '@app/components/form-error';
import { BackgroundOverlay } from '@app/components/loading-overlay';
import { SigningAccountCard } from '@app/components/rpc-transaction-request/signing-account-card';
import { TransactionActionsTitle } from '@app/components/rpc-transaction-request/transaction-actions-title';
import { TransactionError } from '@app/components/rpc-transaction-request/transaction-error';
import { TransactionHeader } from '@app/components/rpc-transaction-request/transaction-header';
import { TransactionRecipientsLayout } from '@app/components/rpc-transaction-request/transaction-recipients.layout';
import { TransactionWrapper } from '@app/components/rpc-transaction-request/transaction-wrapper';
// HACK -- Cat21: a coin of this send was signed for before.
import { SignedBeforeNote } from '@app/components/signed-before-note';
import { FeeEditor } from '@app/features/fee-editor/fee-editor';
import { useFeeEditorContext } from '@app/features/fee-editor/fee-editor.context';
// HACK -- Cat21: what the request keeps out, named before Approve.
import { notEnoughText } from '@app/features/plain-send-coins/not-enough-text';
import { PlainSendCoinsNotice } from '@app/features/plain-send-coins/plain-send-coins-notice';
import {
  heldCoinsLine,
  keptOutText,
  keptOutView,
} from '@app/features/plain-send-coins/plain-send-coins.model';
import { heldForShortfall } from '@app/features/plain-send-coins/plain-send-fees';
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
// HACK -- Cat21: says that the request ended, and names the network when it is not mainnet.
import { PsbtRefusal, PsbtRequestNetwork } from '@app/features/psbt-signer/psbt-request-network';
// HACK -- Cat21: why "Approve" has to be clicked again, and for which fee.
import { ChangedFee } from '@app/features/shown-fee/changed-fee';
// HACK -- Cat21: "Approve" waits until the end of the page was in the window.
import { EndOfShown, WaitsForEnd, scrollToSee } from '@app/features/shown-fee/end-of-shown';
import { FeeChangedLine } from '@app/features/shown-fee/fee-changed-line';
import { useBreakOnNonCompliantEntity } from '@app/query/common/compliance-checker/compliance-checker.query';
import { useCurrentAccountId } from '@app/store/accounts/account';

import { useRpcSendTransferContext } from './rpc-send-transfer.context';
// HACK -- Cat21: the total in bitcoin, with its value in dollars when a price is known.
import { totalSpendText } from './total-spend-text';
import { useRpcSendTransferActions } from './use-rpc-send-transfer-actions';

export function RpcSendTransfer() {
  const currentAccount = useCurrentAccountId();
  const { availableBalance, isLoadingFees, marketData, onUserActivatesFeeEditor, selectedFee } =
    useFeeEditorContext();
  const { recipients, recipientAddresses, amount, origin, isLoadingBalance, tabId } =
    useRpcSendTransferContext();

  const convertToFiatAmount = useConvertCryptoCurrencyToFiatAmount('BTC');
  // HACK -- Cat21: the coins the request may spend, for the kept-out line.
  const sendCoins = usePlainSendCoins();

  useBreakOnNonCompliantEntity(recipientAddresses);

  const isInsufficientBalance = availableBalance.amount.isLessThan(amount.amount);
  /* HACK -- Cat21: with why the request ended, and with the fee of the
     transaction "Approve" signs. Upstream:
  const { approverActions, isBroadcasting, isSubmitted } = useRpcSendTransferActions();
  */
  const {
    approverActions,
    endReason,
    isBroadcasting,
    isSubmitted,
    shownFee,
    shownRate,
    droppedChange,
    change,
    isWaitingForRates,
    isNotCovered,
    buildFailure,
    buildAgain,
    isSignedBefore,
    setEnd,
    setContent,
    setBar,
    isToScroll,
    endId,
    earlierPayment,
  } = useRpcSendTransferActions({ keptOut: keptOutText(sendCoins) });
  const showOverlay = isBroadcasting || isSubmitted;
  /* HACK -- Cat21: the empty room below the last line, in pixels: 12 below the notice, and
     12 below its text or 20 below the fee. */
  const isFeeLast =
    droppedChange === 0 &&
    heldCoinsLine(sendCoins) === null &&
    keptOutView(sendCoins, () => null) === null;
  const roomBelowLastLine = isFeeLast ? 32 : 24;
  // HACK -- Cat21: whether the coins in use are what the request lacks.
  const held = heldForShortfall(sendCoins, shownRate, { recipients, isSendingMax: false });

  const totalFiatValue = useMemo(() => {
    /* HACK -- Cat21: the shown transaction's fee. Upstream:
    const fee = selectedFee?.txFee;
    */
    const fee = shownFee;
    /* HACK -- Cat21: no total without the fee of a transaction. Upstream:
    if (!fee) return '';
    */
    if (!fee) return 'N/A';
    /* HACK -- Cat21: the total in bitcoin, with its value in dollars when a price is known. Upstream:
    return formatCurrency(baseCurrencyAmountInQuote(sumMoney([amount, fee]), marketData));
    */
    return totalSpendText(sumMoney([amount, fee]), marketData);
    /* HACK -- Cat21: Upstream:
  }, [amount, marketData, selectedFee?.txFee]);
    */
  }, [amount, marketData, shownFee]);

  return (
    <TransactionWrapper showOverlay={showOverlay}>
      <Approver requester={origin} width="100%">
        {/* HACK -- Cat21: all that has to be seen. Upstream: <Box position="relative"> */}
        <Box ref={setContent} position="relative">
          <BackgroundOverlay show={showOverlay} />
          <TransactionHeader
            // HACK -- Cat21: a request sends bitcoin only. Upstream:
            // title="Send token"
            title="Send bitcoin"
            // HACK -- Cat21: no "?" to a page of Leather. Upstream:
            // href="https://leather.io/guides/connect-dapps"
            onPressRequestedByLink={e => {
              e.preventDefault();
              analytics.track('user_clicked_requested_by_link', {
                endpoint: 'sendTransfer',
              });
              focusTabAndWindow(tabId);
            }}
          />
          {/* HACK -- Cat21: upstream names no network. */}
          <Box px="space.05">
            <PsbtRequestNetwork />
          </Box>
          <SigningAccountCard
            address={<AccountBitcoinAddress accountId={currentAccount} />}
            availableBalance={availableBalance}
            fiatBalance={convertToFiatAmount(availableBalance)}
            isLoadingBalance={isLoadingBalance}
            // HACK -- Cat21: the payment coins the cat probe could not check.
            unchecked={sendCoins.unchecked}
          />
          <TransactionRecipientsLayout
            title="Bitcoin"
            caption="Bitcoin blockchain"
            avatar={<BtcAvatarIcon />}
            convertToFiatAmount={convertToFiatAmount}
            recipients={recipients}
          />
          <FeeEditor.Trigger
            feeType="fee-rate"
            isLoading={isLoadingFees}
            isSponsored={false}
            marketData={marketData}
            onEditFee={onUserActivatesFeeEditor}
            /* HACK -- Cat21: the shown transaction's rate and fee. Upstream:
            selectedFee={selectedFee}
            */
            selectedFee={{ ...selectedFee, feeRate: shownRate, txFee: shownFee }}
          />
          {/* HACK -- Cat21: why the fee is higher than the chosen rate. */}
          {droppedChange > 0 && (
            <Box px="space.05" pt="space.02" pb="space.03">
              <DroppedChangeLine sats={droppedChange} />
            </Box>
          )}
          {/* HACK -- Cat21: the coins kept out of this send, before Approve. */}
          <Box px="space.05" pb="space.03">
            <PlainSendCoinsNotice
              coins={sendCoins}
              isUseSaid={(isInsufficientBalance || isNotCovered) && held !== null}
            />
          </Box>
        </Box>
        {/* HACK -- Cat21: the end of it, above the empty room. The lines move in from above, and
            their end is only where they come to rest. */}
        <Box className="skip-animation" position="relative">
          <EndOfShown
            end={setEnd}
            style={{ bottom: roomBelowLastLine }}
            data-testid={EndOfRequestSelectors.SendTransfer}
          />
        </Box>
        <Approver.Actions actions={approverActions}>
          {/* HACK -- Cat21: what is behind these buttons is not seen. */}
          <Box ref={setBar} />
          {/* HACK -- Cat21: why the request is not approved any more. */}
          <PsbtRefusal reason={endReason} isReadingAgain={false} />
          {/* HACK -- Cat21: the fee to check, where it is seen without scrolling. */}
          {change && shownFee ? <ChangedFee fee={shownFee} rate={shownRate} /> : null}
          <TransactionActionsTitle amount={totalFiatValue} isLoading={isLoadingBalance} />
          {/* HACK -- Cat21: why the fee is another one than shown before; said beside
              "Approve", where it is seen without scrolling. */}
          {change ? <FeeChangedLine change={change} /> : null}
          {/* HACK -- Cat21: said beside "Approve" too. */}
          {isSignedBefore ? (
            <Box pb="space.03">
              <SignedBeforeNote isSigned />
            </Box>
          ) : null}
          {/* HACK -- Cat21: an earlier transaction may have been sent; with the box "Approve"
              may wait for. */}
          {earlierPayment.found === 'none' ? null : (
            <Box pb="space.03">
              <EarlierTryNotice earlier={earlierPayment} next="payment" />
            </Box>
          )}
          {/* HACK -- Cat21: why "Approve" is off. */}
          {isWaitingForRates ? (
            <Box pb="space.03">
              <FormError text={feeRatesUnknown.options} />
            </Box>
          ) : null}
          {buildFailure ? (
            <Box pb="space.03">
              <FormError text={buildFailure.text} />
              {buildFailure.isPassing ? (
                <styled.button
                  type="button"
                  onClick={buildAgain}
                  textStyle="label.02"
                  textDecoration="underline"
                  cursor="pointer"
                  mt="space.02"
                >
                  Try again
                </styled.button>
              ) : null}
            </Box>
          ) : null}
          <TransactionError
            isLoading={isLoadingBalance}
            /* HACK -- Cat21: also when the coins do not cover the chosen rate. Upstream:
            isInsufficientBalance={isInsufficientBalance}
            */
            isInsufficientBalance={isInsufficientBalance || isNotCovered}
            text={notEnoughText(held, 'Available balance insufficient')}
          />
          {/* HACK -- Cat21: why "Approve" is off, right above it. */}
          {isToScroll ? (
            <Box pb="space.03">
              <WaitsForEnd id={endId} text={scrollToSee.request} />
            </Box>
          ) : null}
        </Approver.Actions>
      </Approver>
    </TransactionWrapper>
  );
}
