// HACK -- Cat21: what the form keeps for another account.
import { type RefObject, useRef, useState } from 'react';
import { Outlet } from 'react-router';

import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Form, Formik } from 'formik';
/* HACK -- Cat21: `Stack` holds the kept-out line above the CTA. Upstream:
import { Box } from 'leather-styles/jsx';
*/
import { Box, Stack } from 'leather-styles/jsx';

/* HACK -- Cat21: `BtcBalance` types the known balance the form opens on. Upstream:
import type { CryptoCurrency } from '@leather.io/models';
*/
import type { BtcBalance, CryptoCurrency } from '@leather.io/models';
import { BtcAvatarIcon, Button, Callout } from '@leather.io/ui';
// HACK -- Cat21: the spendable coins' total as money, for send max.
import { createMoney } from '@leather.io/utils';

/* HACK -- Cat21: the available amount comes from `PlainSendAvailableBalance`. Upstream:
import { formatCurrency } from '@app/common/currency-formatter';
*/
// HACK -- Cat21: "Continue" opens by itself.
import { useReadAgainWhileHeld } from '@app/common/hooks/use-read-again-while-held';
// HACK -- Cat21: the page in place of the form while the balance is not known.
import { BtcBalanceNotKnown } from '@app/components/balance/btc-balance-not-known';
/* HACK -- Cat21: the available line is `PlainSendAvailableBalance`. Upstream:
import { AvailableBalance, ButtonRow, Card, Content, Page } from '@app/components/layout';
*/
import { ButtonRow, Card, Content, Page } from '@app/components/layout';
import { PageHeader } from '@app/features/container/headers/page.header';
// HACK -- Cat21: what the send keeps out, and the CTA held while coins are checked.
import {
  PlainSendAvailableBalance,
  PlainSendCoinsNotice,
} from '@app/features/plain-send-coins/plain-send-coins-notice';
import {
  isCoinsNoticeShown,
  plainSendAvailableSats,
  plainSendFormCta,
} from '@app/features/plain-send-coins/plain-send-coins.model';
// HACK -- Cat21: the account and the network the form is for.
import { useFormOwner } from '@app/pages/cat21-shared/use-form-owner';
// HACK -- Cat21: the three-state balance the form waits on.
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
// HACK -- Cat21: the coin set the form also waits on.
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

import { AmountField } from '../../components/amount-field';
import { SelectedAssetField } from '../../components/selected-asset-field';
import { SendFiatValue } from '../../components/send-fiat-value';
import { TransferRecipientField } from '../../family/bitcoin/components/bitcoin-recipient-field';
import { BitcoinSendMaxButton } from '../../family/bitcoin/components/bitcoin-send-max-button';
import { useSendFormRouteState } from '../../hooks/use-send-form-route-state';
import { createDefaultInitialFormValues, defaultSendFormFormikProps } from '../../send-form.utils';
import { useBtcSendForm } from './use-btc-send-form';

const symbol: CryptoCurrency = 'BTC';

/* HACK -- Cat21: the form opens only on a known balance and coin set, which
   set its send limit and the coins it pays from; while either loads or could
   not be read, the page says so in its place. Another account or network gets a
   form of its own, which starts with the recipient and the amount typed so far. */
export function BtcSendForm() {
  const owner = useFormOwner();
  const typedRef = useRef<TypedSend | null>(null);
  const balance = useCurrentBtcBalance();
  const { coinState } = useCurrentUtxos();
  if (balance.state !== 'known') return <BtcSendFormNotKnown balance={balance} subject="balance" />;
  if (coinState.state !== 'known')
    return <BtcSendFormNotKnown balance={coinState} subject="coins" />;
  return <BtcSendFormWithBalance key={owner} balance={balance.btc} typedRef={typedRef} />;
}

function BtcSendFormNotKnown({
  balance,
  subject,
}: React.ComponentProps<typeof BtcBalanceNotKnown>) {
  return (
    <>
      <PageHeader title="Send" />
      <Content>
        <Page>
          <BtcBalanceNotKnown balance={balance} subject={subject} />
        </Page>
      </Content>
    </>
  );
}

interface TypedSend {
  recipient: string;
  /** Empty for "send all": what that comes to is of the coins of one account. */
  amount: string | number;
}
interface BtcSendFormWithBalanceProps {
  balance: BtcBalance;
  /** What the form holds, for the one that takes its place. */
  typedRef: RefObject<TypedSend | null>;
}
/* HACK -- Cat21: the upstream form, on the known balance `BtcSendForm` hands
   it. Upstream:
export function BtcSendForm() {
*/
function BtcSendFormWithBalance({ balance: knownBalance, typedRef }: BtcSendFormWithBalanceProps) {
  // HACK -- Cat21: "send max" is no entry of the form, and is of one account and network: the
  // form that takes its place for another one starts without it. A name that a kept page carries
  // is none either: the recipient is an address. Upstream: const routeState = …
  const {
    isSendingMax: wasSendingMax,
    recipientBnsName: _name,
    ...routeState
  } = useSendFormRouteState();
  // HACK -- Cat21: read once, when the form opens.
  const [typedBefore] = useState(() => typedRef.current);
  const isPrivate = useIsPrivateMode();
  const marketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const {
    balance,
    calcMaxSpend,
    chooseTransactionFee,
    currentNetwork,
    formRef,
    isSendingMax,
    onFormStateChange,
    onSetIsSendingMax,
    /* HACK -- Cat21: the plain send's coins. Upstream:
    utxos,
    */
    sendCoins,
    validationSchema,
    /* HACK -- Cat21: Upstream:
  } = useBtcSendForm();
  */
  } = useBtcSendForm(knownBalance, typedBefore === null && wasSendingMax === true);
  const cta = plainSendFormCta(sendCoins);
  /* HACK -- Cat21: what the send can pay from (the spendable coins), shown and
     used for send max in place of the account balance; send max waits while
     that total is not known. */
  const availableSats = plainSendAvailableSats(sendCoins);
  // HACK -- Cat21: "Continue" opens by itself once there is a coin to spend.
  useReadAgainWhileHeld(availableSats === 0, sendCoins.readAgain);

  return (
    <>
      <PageHeader title="Send" />
      <Content>
        <Page>
          <Formik
            initialValues={createDefaultInitialFormValues({
              ...routeState,
              // HACK -- Cat21: over what the form before it was opened with.
              ...typedBefore,
              symbol,
            })}
            onSubmit={chooseTransactionFee}
            validationSchema={validationSchema}
            innerRef={formRef}
            {...defaultSendFormFormikProps}
          >
            {props => {
              onFormStateChange(props.values);
              // HACK -- Cat21: see `BtcSendForm`.
              const { recipient, amount } = props.values;
              typedRef.current = { recipient, amount: isSendingMax ? '' : amount };

              return (
                <Form>
                  <Card
                    dataTestId={SendCryptoAssetSelectors.SendForm}
                    // HACK -- Cat21: a notice makes the footer taller, and no field is behind it.
                    isFooterInFlow={
                      Boolean(sendCoins.coinsUnknown) || isCoinsNoticeShown(sendCoins, false)
                    }
                    /* HACK -- Cat21: the kept-out line sits above the CTA, so it
                       is seen before the click; the CTA is held while the coins
                       are checked. Upstream:
                    footer={
                      <ButtonRow>
                        <Button
                          aria-busy={props.isValidating}
                          data-testid={SendCryptoAssetSelectors.PreviewSendTxBtn}
                          type="submit"
                        >
                          Continue
                        </Button>
                        <AvailableBalance
                          balance={formatCurrency(balance.availableBalance)}
                          isPrivate={isPrivate}
                        />
                      </ButtonRow>
                    }
                    */
                    footer={
                      <Stack gap="space.03" width="100%">
                        {/* HACK -- Cat21: why there are no coins to name, with "Try again". */}
                        {sendCoins.coinsUnknown ? (
                          <BtcBalanceNotKnown balance={sendCoins.coinsUnknown} subject="coins" />
                        ) : (
                          <PlainSendCoinsNotice coins={sendCoins} isUseSaid={false} />
                        )}
                        <ButtonRow>
                          <Button
                            aria-busy={props.isValidating}
                            data-testid={SendCryptoAssetSelectors.PreviewSendTxBtn}
                            disabled={cta.held}
                            type="submit"
                          >
                            {cta.label ?? 'Continue'}
                          </Button>
                          {/* HACK -- Cat21: the spendable coins' total, or "Unknown" while a coin is unchecked. Upstream:
                          <AvailableBalance
                            balance={formatCurrency(balance.availableBalance)}
                          */}
                          <PlainSendAvailableBalance coins={sendCoins} isPrivate={isPrivate} />
                        </ButtonRow>
                      </Stack>
                    }
                  >
                    <AmountField
                      autoComplete="off"
                      balance={balance.availableBalance}
                      /* HACK -- Cat21: send max over the spendable coins' total, and none
                         while it is not known. Upstream:
                      bottomInputOverlay={
                        <BitcoinSendMaxButton
                          balance={balance.availableBalance}
                          isSendingMax={isSendingMax}
                          onSetIsSendingMax={onSetIsSendingMax}
                        />
                      }
                      */
                      bottomInputOverlay={
                        availableSats == null ? (
                          <Box height="32px" />
                        ) : (
                          <BitcoinSendMaxButton
                            balance={createMoney(availableSats, 'BTC')}
                            isSendingMax={isSendingMax}
                            onSetIsSendingMax={onSetIsSendingMax}
                          />
                        )
                      }
                      onSetIsSendingMax={onSetIsSendingMax}
                      isSendingMax={isSendingMax}
                      switchableAmount={
                        <SendFiatValue marketData={marketData} assetSymbol={symbol} />
                      }
                    />
                    <SelectedAssetField
                      icon={<BtcAvatarIcon size="xl" />}
                      name="Bitcoin"
                      symbol={symbol}
                    />
                    <TransferRecipientField />
                    {currentNetwork.chain.bitcoin.mode === 'testnet' && (
                      <Callout variant="warning" title="Funds have no value" mt="space.04">
                        This is a Bitcoin testnet transaction.
                      </Callout>
                    )}
                  </Card>
                  <Outlet />

                  {/* This is for testing purposes only, to make sure the form is ready to be submitted. */}
                  {/* HACK -- Cat21: over the plain send's coins. Upstream:
                  {calcMaxSpend(
                    props.values.recipient,
                    utxos.available
                  ).spendableBitcoin.toNumber() > 0 ? (
                  */}
                  {calcMaxSpend(
                    props.values.recipient,
                    sendCoins.spendable
                  ).spendableBitcoin.toNumber() > 0 ? (
                    <Box data-testid={SendCryptoAssetSelectors.SendPageReady}></Box>
                  ) : null}
                </Form>
              );
            }}
          </Formik>
        </Page>
      </Content>
    </>
  );
}
