// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

/**
 * @test-kind component
 * Real:   the amount in the window that sends for a website, the account card with its balance, a
 *         row of the history, and the wallet's formatter for bitcoin
 * Faked:  the account around the card, private mode
 * Proves: these amounts stand in bitcoin, where the window that signs a PSBT has sats
 */
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Approver } from '@leather.io/ui';
import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { ActivityItem } from '@app/features/activity-list/components/activity-item';

import { SigningAccountCard } from './signing-account-card';
import { TransactionRecipientsLayout } from './transaction-recipients.layout';

vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useAccountDisplayName: () => ({ data: 'Account 1' }),
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useCurrentStacksAccount: () => undefined,
}));
vi.mock('@app/ui/components/account/account-avatar/account-avatar-item', () => ({
  AccountAvatarItem: () => null,
}));
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry: () => undefined }),
}));
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/store/settings/settings.actions', () => ({ useTogglePrivateMode: () => vi.fn() }));

afterEach(cleanup);

const amount = createMoney(5_000, 'BTC');
const dollars = createMoney(296, 'USD');
function text() {
  return document.body.textContent?.replaceAll('\u00a0', ' ');
}

describe('an amount outside the window that signs a PSBT', () => {
  it('stands in BTC in the window that sends for a website', () => {
    render(
      <Approver requester="https://site.example">
        <TransactionRecipientsLayout
          avatar={null}
          caption="Bitcoin blockchain"
          recipients={[{ address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', amount }]}
          title="Bitcoin"
          convertToFiatAmount={() => dollars}
        />
      </Approver>
    );
    const shown = screen.getByTestId(SendCryptoAssetSelectors.SendRequestAmount);
    expect(shown.textContent).toBe('0.00005\u00a0BTC');
    expect(text()).toContain('$2.96');
    expect(text()).not.toContain('sats');
  });

  it('stands in BTC on the card with the balance of the account', () => {
    render(
      <Approver requester="https://site.example">
        <SigningAccountCard
          address={null}
          availableBalance={amount}
          fiatBalance={dollars}
          isLoadingBalance={false}
          unchecked={[]}
        />
      </Approver>
    );
    expect(text()).toContain('0.00005000 BTC');
    expect(text()).not.toContain('sats');
  });

  it('stands in bitcoin in the history', () => {
    render(
      <RadixTooltip.Provider>
        <ActivityItem
          item={{
            key: 'sent',
            title: 'BTC',
            caption: 'Today',
            statusLabel: 'Sent',
            balances: { crypto: amount, quote: dollars },
            activityAvatar: 'asset',
            statusIndicator: 'sent',
          }}
          formatCurrency={formatCurrency}
        />
      </RadixTooltip.Provider>
    );
    expect(screen.getByText('0.00005')).toBeTruthy();
    expect(screen.getByText('$2.96')).toBeTruthy();
    expect(text()).not.toContain('sats');
  });
});
