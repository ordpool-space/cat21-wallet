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
import { MAX_FEE_RATE_MULTIPLIER } from '@app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee';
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
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
// HACK -- Cat21: the coin set the screen also waits on.
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

import { ChooseFeeAmount } from './components/choose-fee-amount';
import { ChooseFeeSubtitle } from './components/choose-fee-subtitle';
import { ChooseFeeTabs } from './components/choose-fee-tabs';
import { InsufficientBalanceError } from './components/insufficient-balance-error';

interface BitcoinChooseFeeProps extends FlexProps {
  amount: Money;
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
  maxRecommendedFeeRate?: number;
}
export function BitcoinChooseFee({
  amount,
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
  maxRecommendedFeeRate = 0,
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
  const hasAmount = amount.amount.isGreaterThan(0);
  const [customFeeInitialValue, setCustomFeeInitialValue] = useState(recommendedFeeRate);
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
        {hasAmount && <ChooseFeeAmount amount={amount} showError={showError} />}
        {/* HACK -- Cat21: why coins do not count toward this send. */}
        <PlainSendCoinsNotice coins={sendCoins} />
        {showError ? (
          <InsufficientBalanceError pb={hasAmount ? '0px' : '16px'} />
        ) : (
          <ChooseFeeSubtitle isSendingMax={isSendingMax} />
        )}
        <ChooseFeeTabs
          defaultToCustomFee={defaultToCustomFee}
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
              maxCustomFeeRate={maxRecommendedFeeRate * MAX_FEE_RATE_MULTIPLIER}
            />
          }
          feesList={feesList}
        />
      </Stack>
    </Card>
  );
}
