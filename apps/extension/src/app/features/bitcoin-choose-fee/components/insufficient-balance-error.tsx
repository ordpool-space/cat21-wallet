import { Box, BoxProps, styled } from 'leather-styles/jsx';

import type { HeldAs } from '@shared/cat21/spent-outpoints';

import { notEnoughText } from '@app/features/plain-send-coins/not-enough-text';

// HACK -- Cat21: with the reason when the wallet knows it. Upstream:
// export function InsufficientBalanceError(props: BoxProps) {
interface InsufficientBalanceErrorProps extends BoxProps {
  held: HeldAs | null;
}
export function InsufficientBalanceError({ held, ...props }: InsufficientBalanceErrorProps) {
  return (
    <Box alignItems="center" display="flex" minHeight="40px" {...props}>
      <styled.span color="red.action-primary-default" textAlign="center" textStyle="label.03">
        {notEnoughText(held, 'Fee is too expensive for available bitcoin balance')}
      </styled.span>
    </Box>
  );
}
