import type { ReactNode } from 'react';

import { styled } from 'leather-styles/jsx';

interface DollarsLineProps {
  /** The value in dollars, or nothing without a price. */
  children?: ReactNode;
  testId: string;
}

/**
 * The value in dollars, small below an amount in bitcoin. The line is there without a price too,
 * so the amount above it stays at its place when the price arrives or goes.
 */
export function DollarsLine({ children, testId }: DollarsLineProps) {
  return (
    <styled.span
      display="block"
      minHeight="20px"
      textStyle="caption.01"
      color="ink.text-subdued"
      data-testid={testId}
    >
      {children}
    </styled.span>
  );
}
