import type { ReactNode } from 'react';

import { styled } from 'leather-styles/jsx';

interface DollarsLineProps {
  /** The value in dollars, or nothing without a price. */
  children?: ReactNode;
  /** As high as the small line on the left of a token's row, so both sides stand level. */
  inTokenRow?: boolean;
  testId: string;
}

/**
 * The value in dollars, small below an amount in bitcoin. The line is there without a price too,
 * so the amount above it stays at its place when the price arrives or goes.
 */
export function DollarsLine({ children, inTokenRow = false, testId }: DollarsLineProps) {
  return (
    <styled.span
      display="block"
      minHeight={inTokenRow ? '16px' : '20px'}
      textStyle={inTokenRow ? 'label.03' : 'caption.01'}
      color="ink.text-subdued"
      data-testid={testId}
    >
      {children}
    </styled.span>
  );
}
