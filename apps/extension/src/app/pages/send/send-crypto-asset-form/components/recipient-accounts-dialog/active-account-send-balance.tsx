import { Box, Flex, styled } from 'leather-styles/jsx';

import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { failedReadReason } from '@app/components/balance/balance-not-known-line';
import {
  UncheckedCoinsLine,
  uncheckedAmountText,
} from '@app/components/balance/unchecked-coins-line';
import { PrivateText } from '@app/components/privacy/private-text';
import { plainSendCopy } from '@app/features/plain-send-coins/plain-send-coins-notice';
import { plainSendAvailableSats } from '@app/features/plain-send-coins/plain-send-coins.model';
import type { PlainSendCoins } from '@app/features/plain-send-coins/plain-send-coins.types';
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
import {
  type CurrentBtcBalance,
  useCurrentBtcBalance,
} from '@app/query/bitcoin/balance/btc-balance.hooks';
import { type CoinSetState, useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';

/* HACK -- Cat21: what the active account can pay from, as the send form it
   opens from shows it. */

/** The active account's row in the recipient list, in the send form's states. */
type ActiveSendBalanceView =
  | { state: 'scanning' }
  | { state: 'checking' }
  | { state: 'failed'; reason: string; isRetrying: boolean; retry(): void }
  | { state: 'unchecked'; unchecked: readonly { cause: string }[] }
  | { state: 'known'; sats: number };

/** The data-testid prefix of the active row and of its notice above the list. */
const activeSendBalancePrefix = 'active-send-balance';

/**
 * The state the send form is in, from the reads it waits on: the balance, the
 * coin set, and the plain send's coins. A read still running is "scanning";
 * a failed one names its reason; a coin the cat probe could not check makes
 * the amount unknown; otherwise the spendable coins' total.
 */
export function activeSendBalanceView(
  balance: CurrentBtcBalance,
  coinState: CoinSetState,
  coins: PlainSendCoins & { refetchCoins(): Promise<void>; isRetrying: boolean }
): ActiveSendBalanceView {
  if (balance.state === 'loading' || coinState.state === 'loading') return { state: 'scanning' };
  if (balance.state === 'unknown') {
    return {
      state: 'failed',
      reason: failedReadReason(balance.errorMessage),
      isRetrying: balance.isRetrying,
      retry: balance.retry,
    };
  }
  if (coinState.state === 'unknown') {
    return {
      state: 'failed',
      reason: failedReadReason(coinState.errorMessage),
      isRetrying: coinState.isRetrying,
      retry: coinState.retry,
    };
  }
  if (coins.unchecked.length > 0) return { state: 'unchecked', unchecked: coins.unchecked };
  if (coins.status === 'checking') return { state: 'checking' };
  const sats = plainSendAvailableSats(coins);
  if (sats === null) {
    return {
      state: 'failed',
      reason: plainSendCopy.coinsUnknown,
      isRetrying: coins.isRetrying,
      retry: () => void coins.refetchCoins(),
    };
  }
  return { state: 'known', sats };
}

function useActiveSendBalanceView(): ActiveSendBalanceView {
  const balance = useCurrentBtcBalance();
  const { coinState } = useCurrentUtxos();
  const coins = usePlainSendCoins();
  return activeSendBalanceView(balance, coinState, coins);
}

interface ActiveSendBalanceLabelProps {
  view: ActiveSendBalanceView;
}

/** The words or the amount in the active account's row; nothing pressable. */
export function ActiveSendBalanceLabel({ view }: ActiveSendBalanceLabelProps) {
  if (view.state === 'known') {
    return (
      <styled.span textStyle="label.02" data-testid={activeSendBalancePrefix}>
        <PrivateText>{formatCurrency(createMoney(view.sats, 'BTC'))}</PrivateText>
      </styled.span>
    );
  }
  const words = {
    scanning: 'Scanning addresses',
    checking: plainSendCopy.availableChecking,
    failed: 'Balance unknown',
    unchecked: uncheckedAmountText,
  }[view.state];
  return (
    <styled.span
      textStyle="label.02"
      color="ink.text-subdued"
      data-state={view.state}
      data-testid={`${activeSendBalancePrefix}-${view.state}`}
    >
      {words}
    </styled.span>
  );
}

/** The active account's row label, read from the send form's state. */
export function ActiveAccountSendBalance() {
  return <ActiveSendBalanceLabel view={useActiveSendBalanceView()} />;
}

interface ActiveSendBalanceNoticeLayoutProps {
  view: ActiveSendBalanceView;
}

/**
 * Why the active account's amount is not known, and "Try again", above the
 * list: the rows are pressable, so the button cannot sit inside one.
 */
export function ActiveSendBalanceNoticeLayout({ view }: ActiveSendBalanceNoticeLayoutProps) {
  if (view.state === 'unchecked') {
    return (
      <Box px="space.05" pt="space.03">
        <UncheckedCoinsLine unchecked={view.unchecked} testIdPrefix={activeSendBalancePrefix} />
      </Box>
    );
  }
  if (view.state !== 'failed') return null;
  return (
    <Flex direction="column" gap="space.01" alignItems="flex-start" px="space.05" pt="space.03">
      <styled.span
        textStyle="caption.02"
        color="ink.text-subdued"
        overflowWrap="anywhere"
        data-testid={`${activeSendBalancePrefix}-reason`}
      >
        {view.reason}
      </styled.span>
      <styled.button
        type="button"
        textStyle="label.03"
        textDecoration="underline"
        cursor="pointer"
        aria-busy={view.isRetrying}
        onClick={() => view.retry()}
        data-testid={`${activeSendBalancePrefix}-retry`}
      >
        Try again
      </styled.button>
    </Flex>
  );
}

/** The notice above the recipient list for the active account. */
export function ActiveAccountSendBalanceNotice() {
  return <ActiveSendBalanceNoticeLayout view={useActiveSendBalanceView()} />;
}
