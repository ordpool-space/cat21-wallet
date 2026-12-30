// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Approver } from '@leather.io/ui';
import { createMoney } from '@leather.io/utils';

import { SigningAccountCard } from './signing-account-card';

/* HACK -- Cat21: the signing account card of a site's BTC send request reads
   "Unknown" with why while a payment coin could not be checked, never the
   spendable total. The account name and the Stacks account are mocked as the
   card's collaborators; "Try again" reads the balances again through the
   query client, the boundary mocked here. */

vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useAccountDisplayName: () => ({ data: 'Account 1' }),
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useCurrentStacksAccount: () => undefined,
}));
vi.mock('@app/ui/components/account/account-avatar/account-avatar-item', () => ({
  AccountAvatarItem: () => null,
}));
// The private-mode text needs the store and a tooltip provider this spec does
// not build; it shows its children when private mode is off.
vi.mock('@app/components/privacy/private-text', () => ({
  PrivateText: ({ children }: { children: ReactNode }) => children,
}));
const retry = vi.hoisted(() => vi.fn());
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry }),
}));

afterEach(cleanup);

describe('SigningAccountCard', () => {
  it('an unchecked coin: "Unknown", the reason and Try again, no number', () => {
    render(
      <Approver requester="https://example.com">
        <SigningAccountCard
          address={null}
          availableBalance={createMoney(7_000, 'BTC')}
          fiatBalance={createMoney(500, 'USD')}
          isLoadingBalance={false}
          unchecked={[{ cause: 'cat21-ord answered HTTP 503' }]}
        />
      </Approver>
    );
    expect(screen.getByTestId('signing-account-balance-unchecked-unknown').textContent).toBe(
      'Unknown'
    );
    expect(screen.getByTestId('signing-account-balance-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(document.body.textContent).not.toMatch(/0\.00007|7\s000|\$5/u);
    fireEvent.click(screen.getByTestId('signing-account-balance-unchecked-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('shows the amount when no coin is unchecked', () => {
    render(
      <Approver requester="https://example.com">
        <SigningAccountCard
          address={null}
          availableBalance={createMoney(7_000, 'BTC')}
          fiatBalance={null}
          isLoadingBalance={false}
          unchecked={[]}
        />
      </Approver>
    );
    expect(document.body.textContent).toMatch(/7\s000\ssats/u);
    expect(screen.queryByTestId('signing-account-balance-unchecked-unknown')).toBeNull();
  });
});
