import { useId, useMemo, useState } from 'react';
// HACK -- Cat21: how the page was reached. Upstream:
// import { useLocation, useNavigate } from 'react-router';
import { NavigationType, useLocation, useNavigate, useNavigationType } from 'react-router';

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
// HACK -- Cat21: `styled` for the chosen rate, `Box` for the room below the end. Upstream:
// import { Stack } from 'leather-styles/jsx';
import { Box, Stack, styled } from 'leather-styles/jsx';
import { formatSatAmount } from 'ordpool-sdk/core';

import { decodeBitcoinTx } from '@leather.io/bitcoin';
import type { CryptoCurrency } from '@leather.io/models';
import { Button } from '@leather.io/ui';
/* HACK -- Cat21: the amounts and their value come from `use-amount-text`. Upstream:
import {
  baseCurrencyAmountInQuote,
  createMoney,
  createMoneyFromDecimal,
  satToBtc,
} from '@leather.io/utils';
*/
import { btcToSat, satToBtc } from '@leather.io/utils';

// HACK -- Cat21: see `initiateTransaction`.
import { type SendResult, resultOfError } from '@shared/cat21/outcome-unknown';
import { type SendRefusal, SendRefusedError } from '@shared/cat21/send-refusals';
import { logger } from '@shared/logger';
import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: the amounts come from the SDK, in the unit of their size. Upstream:
// import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: another account or network than the reviewed one.
import { otherOwnerText } from '@app/common/nothing-signed';
import { queryClient } from '@app/common/persistence';
// HACK -- Cat21: the rate below the fee.
import { chosenRateText, formFeeRowValue } from '@app/common/send/utils';
import { FormAddressDisplayer } from '@app/components/address-displayer/form-address-displayer';
// HACK -- Cat21: which part of the fee is change.
import { DroppedChangeLine } from '@app/components/dropped-change-line';
// HACK -- Cat21: an earlier transaction may have been sent.
import { EarlierTryNotice } from '@app/components/earlier-try-notice';
import {
  InfoCardAssetValue,
  InfoCardRow,
  InfoCardSeparator,
} from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
// HACK -- Cat21: why nothing was signed.
import { NotSignedNotice } from '@app/components/not-signed-notice';
// HACK -- Cat21: a coin of this send was signed for before.
import { SignedBeforeNote } from '@app/components/signed-before-note';
import { PageHeader } from '@app/features/container/headers/page.header';
// HACK -- Cat21: the amounts in the unit of their size, and their value in dollars.
import { useAmountText, useValueText } from '@app/features/psbt-signer/hooks/use-amount-text';
// HACK -- Cat21: why the send has to be confirmed again, and whether all of the page was seen.
import { EndOfShown, WaitsForEnd, scrollToSee } from '@app/features/shown-fee/end-of-shown';
import { FeeChangedLine } from '@app/features/shown-fee/fee-changed-line';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';
import { useSeen } from '@app/features/shown-fee/use-seen';
// HACK -- Cat21: see `isAsShown`.
import { assertPaymentAsShown } from '@app/pages/cat21-confirm/signed-as-shown';
import { useBitcoinBroadcastTransaction } from '@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction';
import { useEarlierTries } from '@app/query/bitcoin/transaction/use-earlier-tries';
import { useSignedBefore } from '@app/query/bitcoin/utxos/use-signed-before';
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';
import { useSendResult } from '@app/routes/hooks/use-send-result';
import { tellPaid } from '@app/routes/paid-payments';
import { useBitcoinScureLibNetworkConfig } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { useCurrentAccountNativeSegwitIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';

import { type ReviewedSend, useSendFormNavigate } from '../../hooks/use-send-form-navigate';
// HACK -- Cat21: why nothing was sent.
import { StartAgainNotice } from './start-again-notice';
// HACK -- Cat21: see `confirm`.
import { useConfirmReviewedSend } from './use-confirm-reviewed-send';

const symbol: CryptoCurrency = 'BTC';
// HACK -- Cat21: what a new signature or a new send resolves.
const refusalsOfPage = new Set<SendRefusal>(['locked', 'account-changed', 'network-changed']);

// HACK -- Cat21: see `isAsShown`.
const NOT_AS_SHOWN =
  'The signed transaction is not what this page shows, so nothing was sent. Start again.';

/* HACK -- Cat21: the state is the one `toConfirmAndSignBtcTransaction` sets. Upstream:
function useBtcSendFormConfirmationState() {
  const location = useLocation();
  return {
    tx: get(location.state, 'tx') as string,
    fee: get(location.state, 'fee') as number,
    feeRowValue: get(location.state, 'feeRowValue') as string,
    arrivesIn: get(location.state, 'time') as string,
    recipient: get(location.state, 'recipient') as string,
  };
}
*/
function useReviewedSend(): ReviewedSend {
  return useLocation().state;
}

export function BtcSendFormConfirmation() {
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const navigate = useNavigate();
  /* HACK -- Cat21: with the chosen rate and the change that is part of the fee. Upstream:
  const { tx, recipient, fee, arrivesIn, feeRowValue } = useBtcSendFormConfirmationState();
  */
  const reviewed = useReviewedSend();
  const { tx, fee, time: arrivesIn, feeRate, droppedChange, choice } = reviewed;
  const { recipient } = reviewed.values;
  const feeRowValue = formFeeRowValue(feeRate, 'typed' in choice);
  // HACK -- Cat21: why the transaction on this page is of no use any more.
  const [refusal, setRefusal] = useState<string | null>(null);
  const [isSent, setIsSent] = useState(false);
  // HACK -- Cat21: a page that was opened before, by "Back" or a reload, may have sent it.
  const isFirstVisit = useNavigationType() !== NavigationType.Pop;

  const transaction = useMemo(() => btc.Transaction.fromRaw(hexToBytes(tx)), [tx]);

  const { refetchUtxos } = useCurrentUtxos();

  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const { broadcastTx } = useBitcoinBroadcastTransaction();

  const decodedTx = decodeBitcoinTx(transaction.hex);
  // HACK -- Cat21: read before the send is confirmed.
  const signedBefore = useSignedBefore(
    decodedTx.inputs.map(({ txid, index }) => `${bytesToHex(txid)}:${index}`)
  );

  const earlierPayment = useEarlierTries({
    recipients: [recipient],
    next: 'payment',
    isPaused: isBroadcasting,
  });
  /* HACK -- Cat21: the send is confirmed once the end of the page was in the window. The
     fiat value changes by itself and is not part of what has to be seen again. */
  const {
    setEnd,
    setContent,
    isSeen,
    isToScroll: isEndBelow,
  } = useSeen(
    signedBefore.isReading || earlierPayment.isReading
      ? null
      : textOfShown([
          tx,
          recipient,
          fee,
          feeRate,
          droppedChange,
          reviewed.change,
          signedBefore.isSigned,
          earlierPayment.found,
        ])
  );
  const endId = useId();
  // HACK -- Cat21: confirms the send, or shows it calculated anew when its fee is too old.
  const { change, confirm, isHeld, pressProps, startAgain, notSigned, closeNotSigned } =
    useConfirmReviewedSend(reviewed, initiateTransaction, isSeen);

  /** HACK -- Cat21: why there is no way on with this transaction; null also while it is sent. */
  function whyOfNoUse(): string | null {
    if (refusal !== null) return refusal;
    if (change === null || isBroadcasting || isSent) return null;
    return isFirstVisit ? new SendRefusedError(change).message : otherOwnerText;
  }
  const ofNoUse = whyOfNoUse();
  const isToScroll = isEndBelow && ofNoUse === null;

  const nav = useSendFormNavigate();
  // HACK -- Cat21: also tells a result that comes when this page is gone.
  const { sentFrom, tellLate } = useSendResult();
  /** Then no other page may hold the payment to be sent again, unless it was not sent. */
  function tellIfGone(address: string, late: SendResult) {
    const isTold = tellLate(address, late);
    if (isTold && late.result !== 'failed')
      tellPaid({ ...reviewed.values, isSendingMax: reviewed.isSendingMax, of: late.of });
    return isTold;
  }
  // HACK -- Cat21: where the change goes, and the network the addresses belong to.
  const { address: paymentAddress } = useCurrentAccountNativeSegwitIndexZeroPayer();
  const network = useBitcoinScureLibNetworkConfig();

  const transferAmount = satToBtc(decodedTx.outputs[0].amount.toString()).toString();
  // HACK -- Cat21: every digit of what the transaction pays.
  const sentSats = decodedTx.outputs[0].amount;
  const feeSats = BigInt(fee);
  const amountText = useAmountText();
  const valueText = useValueText();
  /* HACK -- Cat21: no fiat value (and no symbol) when there is none; the card then shows
     the amount alone. Upstream:
  const txFiatValue = formatCurrency(
    baseCurrencyAmountInQuote(createMoneyFromDecimal(Number(transferAmount), symbol), btcMarketData)
  );
  const txFiatValueSymbol = btcMarketData.price.symbol;
  */
  const txFiatValue = valueText(sentSats);
  const txFiatValueSymbol = btcMarketData?.price.symbol ?? '';

  /* HACK -- Cat21: summed in sats, so the amount and the fee make up the total. Upstream:
  const feeInBtc = satToBtc(fee);
  const totalSpend = formatCurrency(
    createMoneyFromDecimal(Number(transferAmount) + Number(feeInBtc), symbol),
    { preset: 'pad-decimals' }
  );
  const sendingValue = formatCurrency(createMoneyFromDecimal(Number(transferAmount), symbol), {
    preset: 'pad-decimals',
  });
  const summaryFee = formatCurrency(createMoney(Number(fee), symbol), { preset: 'pad-decimals' });
  */
  const totalSpend = amountText(sentSats + feeSats);
  const sendingValue = amountText(sentSats);
  const summaryFee = amountText(feeSats);

  // HACK -- Cat21: what leaves the wallet is what this page shows.
  function isAsShown() {
    const { values, isSendingMax, psbt } = reviewed;
    try {
      assertPaymentAsShown(
        { tx, psbt },
        {
          recipient,
          amountSats: isSendingMax ? null : btcToSat(values.amount).toNumber(),
          feeSats: fee,
          paymentAddress,
          network,
        }
      );
      return true;
    } catch (e) {
      logger.error('The signed transaction is not the one shown', e);
      return false;
    }
  }

  // HACK -- Cat21: what was ticked is for one click.
  function confirmOnce() {
    earlierPayment.spendTick();
    return confirm();
  }

  async function initiateTransaction() {
    // HACK -- Cat21: see `isAsShown`.
    if (!isAsShown()) return setRefusal(NOT_AS_SHOWN);
    // HACK -- Cat21: read now, since the wallet may be switched while it is sent.
    const of = sentFrom();
    setIsBroadcasting(true);
    await broadcastTx({
      tx: transaction.hex,
      async onSuccess(txid) {
        setIsSent(true);
        analytics.track('broadcast_transaction', {
          symbol: 'btc',
          amount: Number(transferAmount),
          fee,
          inputs: decodedTx.inputs.length,
          outputs: decodedTx.inputs.length,
        });
        // HACK -- Cat21: the page may be gone before the coins are read, or meanwhile.
        const summary = RouteUrls.SentBtcTxSummary.replace(':txId', `${txid}`);
        const isTold = tellIfGone(summary, { result: 'sent', txid, of });
        await refetchUtxos();
        if (!isTold && !tellIfGone(summary, { result: 'sent', txid, of }))
          void navigate(summary, { state: formBtcTxSummaryState(txid) });

        // invalidate txs query after some time to ensure that the new tx will be shown in the list
        setTimeout(
          () => void queryClient.invalidateQueries({ queryKey: ['btc-txs-by-address'] }),
          2000
        );
      },
      onError(e) {
        analytics.track('broadcast_btc_error', {
          error: e,
        });
        // HACK -- Cat21: nobody would read this page any more.
        const { id: txid } = transaction;
        if (tellIfGone(RouteUrls.SendBtcError, { result: resultOfError(e), txid, of })) return;
        // HACK -- Cat21: the way on is a new signature for the same send.
        if (e instanceof SendRefusedError && refusalsOfPage.has(e.reason)) {
          return setRefusal(e.message);
        }
        void nav.toErrorPage(e, of);
      },
    });
    setIsBroadcasting(false);
  }

  function formBtcTxSummaryState(txId: string) {
    return {
      txLink: {
        blockchain: 'bitcoin',
        txid: txId || '',
      },
      txId,
      recipient,
      fee: summaryFee,
      // HACK -- Cat21: upstream: txValue: transferAmount,
      txValue: formatSatAmount(sentSats),
      arrivesIn,
      totalSpend,
      symbol,
      sendingValue,
      txFiatValue,
      txFiatValueSymbol,
      feeRowValue,
    };
  }

  return (
    <>
      <PageHeader title="Review" />
      <Content>
        <Page>
          <Card
            contentStyle={{
              p: 'space.00',
              // HACK -- Cat21: the arrow keys scroll it too, so all of it can be seen without a mouse.
              role: 'region',
              'aria-label': 'Transaction',
              tabIndex: 0,
            }}
            // HACK -- Cat21: no line of the review is behind the button, whatever its size, and
            // the button is in the window.
            isInWindow
            dataTestId={SendCryptoAssetSelectors.ConfirmationDetails}
            // HACK -- Cat21: a note makes the footer taller.
            isFooterInFlow={signedBefore.isSigned || earlierPayment.found !== 'none'}
            footer={
              // HACK -- Cat21: the notes stand with the button, seen without scrolling.
              <Stack gap="space.03" width="100%">
                <NotSignedNotice text={notSigned} onClose={closeNotSigned} />
                <SignedBeforeNote isSigned={signedBefore.isSigned} />
                <WaitsForEnd id={endId} text={isToScroll ? scrollToSee.transaction : null} />
                <EarlierTryNotice earlier={earlierPayment} next="payment" />
                <Button
                  data-testid={SharedComponentsSelectors.InfoCardButton}
                  aria-busy={isBroadcasting}
                  aria-describedby={isToScroll ? endId : undefined}
                  /* HACK -- Cat21: a press meant for the page before, or for another
                   fee, does not send. Upstream:
                onClick={initiateTransaction}
                */
                  disabled={
                    isHeld ||
                    refusal !== null ||
                    change !== null ||
                    signedBefore.isReading ||
                    earlierPayment.holdsSend
                  }
                  {...pressProps(confirmOnce)}
                  // HACK -- Cat21: words that do not fit beside each other go on below, inside it.
                  style={{ whiteSpace: 'normal', height: 'auto', minHeight: 48, paddingBlock: 8 }}
                  width="100%"
                >
                  Confirm and send transaction
                </Button>
              </Stack>
            }
          >
            <InfoCardAssetValue
              // HACK -- Cat21: a price that arrives moves no line.
              isFiatLineKept
              data-testid={SendCryptoAssetSelectors.ConfirmationDetailsAssetValue}
              fiatSymbol={txFiatValueSymbol}
              fiatValue={txFiatValue}
              mb="space.06"
              mt="space.05"
              px="space.05"
              /* HACK -- Cat21: with its unit, by its size. Upstream:
              symbol={symbol}
              value={transferAmount}
              */
              value={formatSatAmount(sentSats)}
            />

            {/* HACK -- Cat21: with the end of what has to be seen, which is its last line and not
                the room below it, and its height for lines that come later. Upstream:
            <Stack pb="space.06" px="space.06" width="100%"> */}
            <Stack ref={setContent} position="relative" px="space.06" width="100%">
              <InfoCardRow
                title="To"
                // HACK -- Cat21: it takes the room beside the title, which stays whole.
                // Upstream: value={<FormAddressDisplayer address={recipient} />}
                value={<FormAddressDisplayer address={recipient} style={{ flex: '1 1 0' }} />}
                data-testid={SendCryptoAssetSelectors.ConfirmationDetailsRecipient}
              />
              <InfoCardSeparator />
              {/* HACK -- Cat21: test ids of the total, the amount and the rate. */}
              <InfoCardRow
                title="Total spend"
                isValueBelowWhenWide
                value={totalSpend}
                data-testid={SendCryptoAssetSelectors.ConfirmationDetailsTotalSpend}
              />
              <InfoCardRow
                title="Sending"
                isValueBelowWhenWide
                value={sendingValue}
                data-testid={SendCryptoAssetSelectors.ConfirmationDetailsSending}
              />
              <InfoCardRow
                title="Fee"
                isValueBelowWhenWide
                /* HACK -- Cat21: what the transaction pays. Upstream:
                value={feeRowValue}
                */
                value={summaryFee}
                data-testid={SendCryptoAssetSelectors.ConfirmationDetailsFee}
              />
              {/* HACK -- Cat21: the rate that was chosen, and why the fee is higher than it. */}
              <styled.p
                color="ink.text-subdued"
                textAlign="right"
                textStyle="body.02"
                data-testid={SendCryptoAssetSelectors.ConfirmationDetailsChosenRate}
              >
                {chosenRateText(feeRate)}
              </styled.p>
              <DroppedChangeLine sats={droppedChange} />
              {reviewed.change ? <FeeChangedLine change={reviewed.change} /> : null}
              {arrivesIn && (
                <InfoCardRow
                  title="Estimated confirmation time"
                  value={arrivesIn}
                  isValueBelowWhenWide
                />
              )}
              {/* HACK -- Cat21: the fee page keeps the recipient and the amount, reads
                  the coins anew and signs anew; another account gets a new send. */}
              {ofNoUse === null ? null : (
                <StartAgainNotice text={ofNoUse} onStartAgain={startAgain} />
              )}
              <EndOfShown
                end={setEnd}
                bottom={0}
                data-testid={SendCryptoAssetSelectors.ConfirmationDetailsEnd}
              />
            </Stack>
            <Box flexShrink={0} pb="space.06" />
          </Card>
        </Page>
      </Content>
    </>
  );
}
