import { Box, Flex, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { fiatValueOf } from '@app/common/fiat-value';
import { AccountBalanceLines } from '@app/components/account-total-balance.layout';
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
import {
  type CoinSetState,
  useCurrentNativeSegwitUtxos,
  useCurrentUtxos,
} from '@app/query/bitcoin/utxos/utxos.hooks';
import { useBtcPrice } from '@app/query/common/market-data/market-data.hooks';

/* HACK -- Cat21: what the active account can pay from, as the send form it
   opens from shows it. */

/** The active account's row in the recipient list, in the send form's states. */
type FailedLabel = 'Balance unknown' | 'Coins unknown' | 'Unknown';

type ActiveSendBalanceView =
  | { state: 'scanning' }
  | { state: 'checking' }
  | {
      state: 'failed';
      /**
       * The send form's words: "Balance unknown", "Coins unknown" for the
       * account's coin set, "Unknown" (its available line) for the payment coins.
       */
      label: FailedLabel;
      reason: string;
      isRetrying: boolean;
      retry(): void;
    }
  | { state: 'unchecked'; unchecked: readonly { cause: string }[] }
  | { state: 'known'; sats: number };

/** The data-testid prefix of the active row and of its notice above the list. */
const activeSendBalancePrefix = 'active-send-balance';
const dollarsTestId = `${activeSendBalancePrefix}-dollars`;

function failed(
  label: FailedLabel,
  read: { errorMessage: string; isRetrying: boolean; retry(): void }
): ActiveSendBalanceView {
  return {
    state: 'failed',
    label,
    reason: failedReadReason(read.errorMessage),
    isRetrying: read.isRetrying,
    retry: read.retry,
  };
}

/**
 * The state the send form is in, from the reads it waits on: the balance, the
 * account's coin set, the payment coin set the plain send reads, and the
 * plain send's coins, in the order the form reads them. A read still running
 * is "scanning"; a failed one names its reason, in the form's words; a coin
 * the cat probe could not check makes
 * the amount unknown; coins still being checked are "checking"; otherwise the
 * spendable coins' total.
 *
 * @knipignore -- used in this file; exported for its spec.
 */
export function activeSendBalanceView(
  balance: CurrentBtcBalance,
  accountCoinSet: CoinSetState,
  paymentCoinSet: CoinSetState,
  coins: PlainSendCoins
): ActiveSendBalanceView {
  // In the send form's order: the balance first, then the account's coin
  // set, then the payment coins its available line reads.
  if (balance.state === 'loading') return { state: 'scanning' };
  if (balance.state === 'unknown') return failed('Balance unknown', balance);
  if (accountCoinSet.state === 'loading') return { state: 'scanning' };
  if (accountCoinSet.state === 'unknown') return failed('Coins unknown', accountCoinSet);
  if (paymentCoinSet.state === 'loading') return { state: 'scanning' };
  // The form's available line reads "Unknown" here; the row adds why.
  if (paymentCoinSet.state === 'unknown') return failed('Unknown', paymentCoinSet);
  if (coins.unchecked.length > 0) return { state: 'unchecked', unchecked: coins.unchecked };
  const sats = plainSendAvailableSats(coins);
  // Not settled yet: the send form says "Checking…" too.
  if (sats === null) return { state: 'checking' };
  return { state: 'known', sats };
}

function useActiveSendBalanceView(): ActiveSendBalanceView {
  const balance = useCurrentBtcBalance();
  const { coinState: accountCoinSet } = useCurrentUtxos();
  const { coinState: paymentCoinSet } = useCurrentNativeSegwitUtxos();
  const coins = usePlainSendCoins();
  return activeSendBalanceView(balance, accountCoinSet, paymentCoinSet, coins);
}

interface ActiveSendBalanceLabelProps {
  /** The value of a known amount in dollars, or null without a price. */
  dollars: Money | null;
  view: ActiveSendBalanceView;
}

/** The words in place of an amount in the active account's row. */
function labelWords(view: Exclude<ActiveSendBalanceView, { state: 'known' }>): string {
  if (view.state === 'failed') return view.label;
  if (view.state === 'unchecked') return uncheckedAmountText;
  if (view.state === 'checking') return plainSendCopy.availableChecking;
  return 'Scanning addresses';
}

/**
 * The words or the amount in the active account's row, in two lines like the rows of the other
 * accounts; nothing pressable.
 *
 * @knipignore -- used in this file; exported for its spec.
 */
export function ActiveSendBalanceLabel({ dollars, view }: ActiveSendBalanceLabelProps) {
  if (view.state === 'known') {
    return (
      <AccountBalanceLines
        dollarsTestId={dollarsTestId}
        dollars={dollars && <PrivateText>{formatCurrency(dollars)}</PrivateText>}
      >
        <styled.span textStyle="label.02" data-testid={activeSendBalancePrefix}>
          <PrivateText>{formatCurrency(createMoney(view.sats, 'BTC'))}</PrivateText>
        </styled.span>
      </AccountBalanceLines>
    );
  }
  const words = labelWords(view);
  return (
    <AccountBalanceLines dollarsTestId={dollarsTestId}>
      <styled.span
        textStyle="label.02"
        color="ink.text-subdued"
        data-state={view.state}
        data-testid={`${activeSendBalancePrefix}-${view.state}`}
      >
        {words}
      </styled.span>
    </AccountBalanceLines>
  );
}

/** The active account's row label, read from the send form's state. */
export function ActiveAccountSendBalance() {
  const view = useActiveSendBalanceView();
  const { price } = useBtcPrice();
  const dollars = view.state === 'known' ? fiatValueOf(createMoney(view.sats, 'BTC'), price) : null;
  return <ActiveSendBalanceLabel dollars={dollars} view={view} />;
}

interface ActiveSendBalanceNoticeLayoutProps {
  view: ActiveSendBalanceView;
}

/**
 * Why the active account's amount is not known, and "Try again", above the
 * list: the rows are pressable, so the button cannot sit inside one.
 *
 * @knipignore -- used in this file; exported for its spec.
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
