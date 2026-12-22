import { useMemo } from 'react';

import { Box } from 'leather-styles/jsx';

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
import { BackgroundOverlay } from '@app/components/loading-overlay';
import { TransactionActionsTitle } from '@app/components/rpc-transaction-request/transaction-actions-title';
import { TransactionError } from '@app/components/rpc-transaction-request/transaction-error';
import { TransactionHeader } from '@app/components/rpc-transaction-request/transaction-header';
import { TransactionRecipientsLayout } from '@app/components/rpc-transaction-request/transaction-recipients.layout';
import { TransactionWrapper } from '@app/components/rpc-transaction-request/transaction-wrapper';
import { FeeEditor } from '@app/features/fee-editor/fee-editor';
import { useFeeEditorContext } from '@app/features/fee-editor/fee-editor.context';
// HACK -- Cat21: what the request keeps out, named before Approve.
import { PlainSendCoinsNotice } from '@app/features/plain-send-coins/plain-send-coins-notice';
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
// HACK -- Cat21: says that the request ended.
import { PsbtRefusal } from '@app/features/psbt-signer/psbt-request-network';
import { SigningAccountCard } from '@app/features/rpc-stacks-transaction-request/signing-account-card/signing-account-card';
import { useBreakOnNonCompliantEntity } from '@app/query/common/compliance-checker/compliance-checker.query';
import { useCurrentAccountId } from '@app/store/accounts/account';

import { useRpcSendTransferContext } from './rpc-send-transfer.context';
// HACK -- Cat21: the total in fiat, or in BTC when no price is known.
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
  const { approverActions, endReason, isBroadcasting, isSubmitted } = useRpcSendTransferActions();
  const showOverlay = isBroadcasting || isSubmitted;

  const totalFiatValue = useMemo(() => {
    const fee = selectedFee?.txFee;
    if (!fee) return '';
    /* HACK -- Cat21: the total in BTC when no price is known. Upstream:
    return formatCurrency(baseCurrencyAmountInQuote(sumMoney([amount, fee]), marketData));
    */
    return totalSpendText(sumMoney([amount, fee]), marketData);
  }, [amount, marketData, selectedFee?.txFee]);

  return (
    <TransactionWrapper showOverlay={showOverlay}>
      <Approver requester={origin} width="100%">
        <Box position="relative">
          <BackgroundOverlay show={showOverlay} />
          <TransactionHeader
            title="Send token"
            href="https://leather.io/guides/connect-dapps"
            onPressRequestedByLink={e => {
              e.preventDefault();
              analytics.track('user_clicked_requested_by_link', {
                endpoint: 'sendTransfer',
              });
              focusTabAndWindow(tabId);
            }}
          />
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
            selectedFee={selectedFee}
          />
          {/* HACK -- Cat21: the coins kept out of this send, before Approve. */}
          <Box px="space.05" pb="space.03">
            <PlainSendCoinsNotice coins={sendCoins} />
          </Box>
        </Box>
        <Approver.Actions actions={approverActions}>
          {/* HACK -- Cat21: why the request is not approved any more. */}
          <PsbtRefusal reason={endReason} isReadingAgain={false} />
          <TransactionActionsTitle amount={totalFiatValue} isLoading={isLoadingBalance} />
          <TransactionError
            isLoading={isLoadingBalance}
            isInsufficientBalance={isInsufficientBalance}
          />
        </Approver.Actions>
      </Approver>
    </TransactionWrapper>
  );
}
