import { Flex, styled } from 'leather-styles/jsx';

import { readFailureReason } from '@app/common/read-failure-reason';

/* HACK -- Cat21: a balance on Home that is not known says so, with why and
   a way to read it again, never an amount. */

/** Why the available balance is unknown while coins could not be checked. */
export function uncheckedCoinsReason(count: number, causes: readonly string[]): string {
  const coins = count === 1 ? '1 coin' : `${count} coins`;
  return `${coins} could not be checked: ${causes.join('; ')}`;
}

/** Why a balance read failed, with every URL in it shown as its origin only. */
export function failedReadReason(errorMessage: string): string {
  return errorMessage
    ? `Reason: ${readFailureReason(errorMessage)}`
    : 'Reason: the balance could not be read.';
}

interface BalanceNotKnownLineProps {
  /** What stands in place of the amount: "Balance unknown", or "Unknown". */
  label: string;
  reason: string;
  isRetrying: boolean;
  onRetry(): void;
  /** The text style of the label, the one the amount has in its place. */
  labelTextStyle: 'heading.02' | 'heading.05' | 'label.02';
  /** The data-testid prefix: `<prefix>-unknown`, `<prefix>-reason`, `<prefix>-retry`. */
  testIdPrefix: string;
}

export function BalanceNotKnownLine({
  label,
  reason,
  isRetrying,
  onRetry,
  labelTextStyle,
  testIdPrefix,
}: BalanceNotKnownLineProps) {
  return (
    <Flex direction="column" gap="space.01" alignItems="flex-start">
      <styled.span
        textStyle={labelTextStyle}
        color="ink.text-subdued"
        data-testid={`${testIdPrefix}-unknown`}
      >
        {label}
      </styled.span>
      <styled.span
        textStyle="caption.02"
        color="ink.text-subdued"
        overflowWrap="anywhere"
        data-testid={`${testIdPrefix}-reason`}
      >
        {reason}
      </styled.span>
      <styled.button
        type="button"
        textStyle="label.03"
        textDecoration="underline"
        cursor="pointer"
        aria-busy={isRetrying}
        onClick={() => onRetry()}
        data-testid={`${testIdPrefix}-retry`}
      >
        Try again
      </styled.button>
    </Flex>
  );
}
