// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TokenDetailsActionsRow } from './token-details-actions';

/* HACK -- Cat21: the wallet has no swap, so the token details actions offer
   Send and Receive and no Swap. */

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
