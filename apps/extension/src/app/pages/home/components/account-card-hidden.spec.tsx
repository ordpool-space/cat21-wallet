// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { WalletSettings, settingsWith } from '@tests/unit/hidden-amounts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

import { AccountCard } from './account-card';

/* The total balance on Home with the real setting. The balance is given in the shape the page's
   hook returns. */

const total = { cents: 0 };

vi.mock('../use-home-page-state', () => ({
  useHomePageState: () => ({
    totalBalance: { state: 'success', value: createMoney(total.cents, 'USD') },
    availableBalance: { state: 'success', value: { state: 'known', value: createMoney(0, 'USD') } },
    balanceRetry: { isRetrying: false, retry: vi.fn() },
    isPrivateMode: useIsPrivateMode(),
    togglePrivateMode: vi.fn(),
  }),
}));
vi.mock('@app/pages/settings/components/network-switcher', () => ({
  NetworkSwitcherBadge: () => null,
}));
vi.mock('@app/common/hooks/use-scale-text', () => ({ useScaleText: () => undefined }));
vi.mock('@app/common/hooks/use-media-query', () => ({ useViewportMinWidth: () => false }));

afterEach(cleanup);

/** The total balance as it is drawn; its color is one of its classes. */
function drawnTotal(cents: number, { isHidden }: { isHidden: boolean }) {
  total.cents = cents;
  render(
    <WalletSettings store={settingsWith({ isHidden })}>
      <AccountCard />
    </WalletSettings>
  );
  const element = screen.getByTestId(SharedComponentsSelectors.AccountCardBalanceText);
  const { outerHTML, className } = element;
  cleanup();
  return { outerHTML, className };
}

describe('the total balance on Home with hidden amounts', () => {
  it('looks the same for nothing as for something', () => {
    const nothing = drawnTotal(0, { isHidden: true });
    expect(nothing.outerHTML).toContain('***');
    expect(nothing).toEqual(drawnTotal(73_176, { isHidden: true }));
  });

  it('has a color of its own for nothing only while the amounts are shown', () => {
    const nothing = drawnTotal(0, { isHidden: false });
    const something = drawnTotal(73_176, { isHidden: false });
    expect(nothing.className).not.toBe(something.className);
    expect(drawnTotal(0, { isHidden: true }).className).toBe(something.className);
  });
});
