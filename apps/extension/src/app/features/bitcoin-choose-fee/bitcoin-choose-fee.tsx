import { useState } from 'react';

import { Box, Flex, FlexProps, Stack } from 'leather-styles/jsx';

import type { BtcFeeType, Money } from '@leather.io/models';

import type { TransferRecipient } from '@shared/models/form.model';

/* HACK -- Cat21: the available amount comes from `PlainSendAvailableBalance`. Upstream:
import { formatCurrency } from '@app/common/currency-formatter';
*/
/* HACK -- Cat21: the three-state balance; the fee choice waits for a known one. Upstream:
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { BtcBalanceNotKnown } from '@app/components/balance/btc-balance-not-known';
import { BitcoinCustomFee } from '@app/components/bitcoin-custom-fee/bitcoin-custom-fee';
/* HACK -- Cat21: the bound for a typed rate comes from its rule. Upstream:
import { MAX_FEE_RATE_MULTIPLIER } from '@app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee';
*/
import { usableFeeRate } from '@app/components/bitcoin-custom-fee/custom-fee-rate';
import { OnChooseFeeArgs } from '@app/components/bitcoin-fees-list/bitcoin-fees-list';
/* HACK -- Cat21: the available line is `PlainSendAvailableBalance`. Upstream:
import { AvailableBalance, Card } from '@app/components/layout';
*/
import { Card } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
// HACK -- Cat21: the plain send's coins, and what it keeps out.
import {
  PlainSendAvailableBalance,
  PlainSendCoinsNotice,
  PlainSendHeld,
} from '@app/features/plain-send-coins/plain-send-coins-notice';
import { isCoinsNoticeShown } from '@app/features/plain-send-coins/plain-send-coins.model';
import { heldForShortfall } from '@app/features/plain-send-coins/plain-send-fees';
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
// HACK -- Cat21: the coin set the screen also waits on.
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

import { ChooseFeeAmount } from './components/choose-fee-amount';
import { ChooseFeeSubtitle } from './components/choose-fee-subtitle';
/* HACK -- Cat21: with the tab names. Upstream:
import { ChooseFeeTabs } from './components/choose-fee-tabs';
*/
import { ChooseFeeTabs, CustomFeeTabs } from './components/choose-fee-tabs';
import { InsufficientBalanceError } from './components/insufficient-balance-error';

interface BitcoinChooseFeeProps extends FlexProps {
  amount: Money;
  /* HACK -- Cat21: the amount the transaction sends at a fee rate; null is the
     standard rate. */
  amountAtRate(feeRate: number | null): Money;
  // HACK -- Cat21: the rate of the highlighted option, null when none is.
  selectedFeeRate: number | null;
  defaultToCustomFee: boolean;
  feesList: React.JSX.Element;
  isLoading: boolean;
  isSendingMax: boolean;
  onChooseFee({ feeRate, feeValue, time }: OnChooseFeeArgs): Promise<void>;
  onSetSelectedFeeType(value: BtcFeeType | null): void;
  onValidateBitcoinSpend(value: number): boolean;
  recipients: TransferRecipient[];
  recommendedFeeRate: string;
  showError: boolean;
  /* HACK -- Cat21: the network's high rate, null while it is not known. Upstream:
  maxRecommendedFeeRate?: number;
  */
  highFeeRate: number | null;
}
export function BitcoinChooseFee({
  amount,
  amountAtRate,
  selectedFeeRate,
  defaultToCustomFee,
  feesList,
  isLoading,
  isSendingMax,
  onChooseFee,
  onSetSelectedFeeType,
  onValidateBitcoinSpend,
  recipients,
  recommendedFeeRate,
  showError,
  highFeeRate,
  ...rest
}: BitcoinChooseFeeProps) {
  /* HACK -- Cat21: Upstream:
  const { btc: balance } = useCurrentBtcBalanceWithFallback();
  */
  const balanceState = useCurrentBtcBalance();
  // HACK -- Cat21: the coin set, known or not; see the gate below.
  const { coinState } = useCurrentUtxos();
  // HACK -- Cat21: the coins the fee is priced over; see the gate below.
  const sendCoins = usePlainSendCoins();
  /* HACK -- Cat21: `hasAmount` reads the shown amount, below. Upstream:
  const hasAmount = amount.amount.isGreaterThan(0);
  */
  const [customFeeInitialValue, setCustomFeeInitialValue] = useState(recommendedFeeRate);
  /* HACK -- Cat21: "send max" shows the amount of the transaction at the
     chosen rate: the typed one on the custom tab, else the highlighted
     option's. A typed rate that is not usable is no choice. */
  const [openTab, setOpenTab] = useState<string | null>(null);
  const isCustomTab = openTab == null ? defaultToCustomFee : openTab === CustomFeeTabs.Custom;
  const chosenRate = isCustomTab
    ? usableFeeRate(customFeeInitialValue, highFeeRate)
    : selectedFeeRate;
  const shownAmount = isSendingMax ? amountAtRate(chosenRate) : amount;
  const hasAmount = shownAmount.amount.isGreaterThan(0);
  // Without the network's rates no amount is known, which is no shortfall.
  const isAmountUnknown = isSendingMax && highFeeRate == null;
  const isNotCovered = showError || (isSendingMax && !hasAmount);
  // HACK -- Cat21: whether the coins in use are what the send lacks, at the chosen rate.
  const held = heldForShortfall(sendCoins, chosenRate ?? highFeeRate, { recipients, isSendingMax });
  const isUseSaid = isNotCovered && !isAmountUnknown && held !== null;
  const isPrivate = useIsPrivateMode();

  if (isLoading) {
    return (
      <Flex py="108px" justifyContent="center" alignItems="center" width="100%">
        <LoadingSpinner />
      </Flex>
    );
  }

  /* HACK -- Cat21: no fee is offered against a balance or coin set that is
     not known; the fees and the spend check are priced from the plain send's
     coins (`usePlainSendCoins`). */
  if (balanceState.state !== 'known')
    return <BtcBalanceNotKnown balance={balanceState} subject="balance" />;
  if (coinState.state !== 'known')
    return <BtcBalanceNotKnown balance={coinState} subject="coins" />;
  /* HACK -- Cat21: the screen shows the spendable coins' total, not the balance. Upstream:
  const balance = balanceState.btc;
  */
  /* HACK -- Cat21: no fee is offered while the plain send's coins are still
     checked or could not be read; the screen says which, and what it keeps out. */
  if (sendCoins.status !== 'ready')
    return <PlainSendHeld coins={sendCoins} hold={{ kind: 'coins' }} onReject={null} />;

  return (
    <Card
      border="unset"
      // HACK -- Cat21: a coin that is not checked makes the footer taller, and no fee is behind it.
      isFooterInFlow={isCoinsNoticeShown(sendCoins, isUseSaid)}
      footer={
        <Box mt="space.05" width="100%">
          {/* HACK -- Cat21: the spendable coins' total, or "Unknown" while a coin is unchecked. Upstream:
          <AvailableBalance
            balance={formatCurrency(balance.availableBalance)}
            isPrivate={isPrivate}
          />
          */}
          <PlainSendAvailableBalance coins={sendCoins} isPrivate={isPrivate} />
        </Box>
      }
      {...rest}
    >
      <Stack alignItems="center" width="100%">
        {/* HACK -- Cat21: Upstream:
        {hasAmount && <ChooseFeeAmount amount={amount} showError={showError} />}
        */}
        {hasAmount && !isAmountUnknown && (
          <ChooseFeeAmount amount={shownAmount} showError={showError} />
        )}
        {/* HACK -- Cat21: why coins do not count toward this send. */}
        <PlainSendCoinsNotice coins={sendCoins} isUseSaid={isUseSaid} />
        {/* HACK -- Cat21: also when nothing is left to send at the chosen rate. Upstream:
        {showError ? (
          <InsufficientBalanceError pb={hasAmount ? '0px' : '16px'} />
        ) : (
          <ChooseFeeSubtitle isSendingMax={isSendingMax} />
        )}
        */}
        {isNotCovered && !isAmountUnknown ? (
          <InsufficientBalanceError held={held} pb={hasAmount ? '0px' : '16px'} />
        ) : null}
        {isNotCovered || isAmountUnknown ? null : (
          <ChooseFeeSubtitle isSendingMax={isSendingMax} isRateChosen={chosenRate != null} />
        )}
        <ChooseFeeTabs
          onTabChange={setOpenTab}
          // HACK -- Cat21: see `openTab`. Upstream:
          // defaultToCustomFee={defaultToCustomFee}
          isCustomTab={isCustomTab}
          customFee={
            <BitcoinCustomFee
              amount={amount.amount.toNumber()}
              customFeeInitialValue={customFeeInitialValue}
              hasInsufficientBalanceError={showError}
              isSendingMax={isSendingMax}
              onChooseFee={onChooseFee}
              onSetSelectedFeeType={onSetSelectedFeeType}
              onValidateBitcoinSpend={onValidateBitcoinSpend}
              recipients={recipients}
              setCustomFeeInitialValue={setCustomFeeInitialValue}
              /* HACK -- Cat21: Upstream:
              maxCustomFeeRate={maxRecommendedFeeRate * MAX_FEE_RATE_MULTIPLIER}
              */
              highFeeRate={highFeeRate}
            />
          }
          feesList={feesList}
        />
      </Stack>
    </Card>
  );
}
