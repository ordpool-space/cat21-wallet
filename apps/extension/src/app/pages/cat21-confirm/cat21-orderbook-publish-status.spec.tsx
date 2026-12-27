// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Cat21OrderbookPublishStatus } from './cat21-orderbook-publish-status';

afterEach(cleanup);

describe('Cat21OrderbookPublishStatus: an ask that is not published', () => {
  it.each([
    ['no-orderbook', 'There is no orderbook on this network.'],
    ['network-error', 'Could not reach the orderbook. Check your connection and try again.'],
  ] as const)('%s reads "%s"', (code, sentence) => {
    render(
      <Cat21OrderbookPublishStatus
        state={{ step: 'error', error: { code } }}
        onClose={() => undefined}
      />
    );
    expect(screen.getByText(sentence).textContent).toBe(sentence);
  });
});
