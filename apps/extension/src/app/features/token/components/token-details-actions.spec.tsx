// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TokenDetailsActionsRow } from './token-details-actions';

/* HACK -- Cat21: the wallet has no swap, so the token details actions offer
   Send and Receive and no Swap. The feature flags are mocked as the row's
   collaborator. */

vi.mock('@app/features/feature-flags', () => ({ useFlags: () => ({ releaseOnramperBuy: false }) }));

afterEach(cleanup);

describe('TokenDetailsActionsRow', () => {
  it('offers Send and Receive, and no Swap', () => {
    render(
      <MemoryRouter>
        <TokenDetailsActionsRow receivePath="/receive/btc" />
      </MemoryRouter>
    );
    expect(screen.getByTestId('token-details-send-btn')).toBeTruthy();
    expect(screen.getByTestId('token-details-receive-btn')).toBeTruthy();
    expect(screen.queryByTestId('token-details-swap-btn')).toBeNull();
    expect(screen.queryByText('Swap')).toBeNull();
  });
});
