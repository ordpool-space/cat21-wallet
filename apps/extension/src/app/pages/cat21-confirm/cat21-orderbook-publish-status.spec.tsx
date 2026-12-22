// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Cat21OrderbookPublishStatus } from './cat21-orderbook-publish-status';

afterEach(cleanup);

describe('Cat21OrderbookPublishStatus: a failed publish', () => {
  it.each([
    [
      'maybe-posted',
      'It is not certain that your ask reached the orderbook. Try again in 10 minutes.',
    ],
    [
      'cat-coin-spent',
      "This cat's coin was just spent by another transaction, so your ask was not published.",
    ],
    [
      'spent-coins-unreadable',
      'The wallet could not check which coins are already spent, so your ask was not published.',
    ],
    ['network-error', 'Could not reach the orderbook. Check your connection and try again.'],
  ] as const)('%s', (code, text) => {
    render(
      <Cat21OrderbookPublishStatus state={{ step: 'error', error: { code } }} onClose={vi.fn()} />
    );
    expect(screen.getByText(text)).toBeTruthy();
  });
});
