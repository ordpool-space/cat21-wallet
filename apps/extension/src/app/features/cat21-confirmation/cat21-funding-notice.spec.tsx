// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Cat21FundingNotice } from './cat21-funding-notice';
import type { FundingNoticeModel } from './cat21-funding-notice.model';

const address = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';

afterEach(cleanup);

function renderNotice(model: FundingNoticeModel, onTryAgain: (() => void) | null) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Cat21FundingNotice
        model={model}
        limitReason="Address bc1p0xlx…zk5jj0 isn’t on this account’s allowlist."
        limitTitle={address}
        onTryAgain={onTryAgain}
        context={{
          feeRate: 5,
          linkFor: () => null,
          topology: 'separate-payment-address',
          fiat: null,
        }}
        onChooseCoin={vi.fn()}
      />
    </QueryClientProvider>
  );
}

describe('the box that says why the action cannot be funded', () => {
  it('shows the full address a limit names on hover over the limit', () => {
    renderNotice({ kind: 'insufficient', reason: 'Add funds.' }, vi.fn());
    expect(screen.getByTestId('cat21-funding-notice-limit').title).toBe(address);
    expect(screen.queryByTestId('cat21-funding-notice-try-again')).toBeNull();
  });

  it('offers "Try again" beside a preview that a later read may prepare', () => {
    const tryAgain = vi.fn();
    renderNotice({ kind: 'unavailable', reason: 'Not prepared.' }, tryAgain);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(tryAgain).toHaveBeenCalledTimes(1);
  });

  it('offers none beside an answer that stays', () => {
    renderNotice({ kind: 'unavailable', reason: 'Refused.' }, null);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
