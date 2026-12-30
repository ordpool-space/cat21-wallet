import { Flex, styled } from 'leather-styles/jsx';

import { uncheckedCoinsReason } from '@app/components/balance/balance-not-known-line';
import { useRetryBtcReads } from '@app/query/common/account-balance/use-retry-btc-reads';

/* HACK -- Cat21: why a BTC amount reads "Unknown": coins the cat probe could
   not check are held back, so the amount without them is not the amount. */

/** The text in place of a BTC amount while a coin is unchecked. */
export const uncheckedAmountText = 'Unknown';

/** How many coins could not be checked and the distinct causes, in coin order. */
function uncheckedCoinsSummary(unchecked: readonly { cause: string }[]) {
  return {
    count: unchecked.length,
    causes: [...new Set(unchecked.map(({ cause }) => cause))],
  };
}

/** Why the amount is unknown: "N coin(s) could not be checked: <causes>". */
export function uncheckedCoinsReasonOf(unchecked: readonly { cause: string }[]): string {
  const { count, causes } = uncheckedCoinsSummary(unchecked);
  return uncheckedCoinsReason(count, causes);
}

interface UncheckedCoinsLineProps {
  unchecked: readonly { cause: string }[];
  /** The data-testid prefix: `<prefix>-reason`, `<prefix>-retry`. */
  testIdPrefix: string;
}

/**
 * The line under an "Unknown" BTC amount: how many coins could not be checked
 * and why, and "Try again", which reads the balances and coins again.
 */
export function UncheckedCoinsLine({ unchecked, testIdPrefix }: UncheckedCoinsLineProps) {
  const { isRetrying, retry } = useRetryBtcReads();
  return (
    <Flex direction="column" gap="space.01" alignItems="flex-start">
      <styled.span
        textStyle="caption.02"
        color="ink.text-subdued"
        overflowWrap="anywhere"
        data-testid={`${testIdPrefix}-reason`}
      >
        {uncheckedCoinsReasonOf(unchecked)}
      </styled.span>
      <styled.button
        type="button"
        textStyle="label.03"
        textDecoration="underline"
        cursor="pointer"
        aria-busy={isRetrying}
        onClick={() => retry()}
        data-testid={`${testIdPrefix}-retry`}
      >
        Try again
      </styled.button>
    </Flex>
  );
}
