// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { AccountCard } from './account-card';

/* HACK -- Cat21: Home's total balance when it could not be read. The page
   state hook is mocked as the card's collaborator, in the shape it returns;
   the network badge, the tooltip and the text scaling are mocked as layout
   collaborators this spec does not build. */

const state = vi.hoisted(() => {
  const stub: { totalBalance: object; retry(): void } = {
    totalBalance: { state: 'loading' },
    retry: () => undefined,
  };
  return stub;
});

vi.mock('../use-home-page-state', () => ({
  useHomePageState: () => ({
    totalBalance: state.totalBalance,
    availableBalance: { state: 'success', value: { state: 'known', value: createMoney(0, 'USD') } },
    balanceRetry: { isRetrying: false, retry: state.retry },
    stxAccountBalance: { state: 'loading' },
    isPrivateMode: false,
    togglePrivateMode: () => undefined,
  }),
}));
vi.mock('@app/ui/components/tooltip/basic-tooltip', () => ({
  BasicTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@app/pages/settings/components/network-switcher', () => ({
  NetworkSwitcherBadge: () => null,
}));
vi.mock('@app/common/hooks/use-scale-text', () => ({ useScaleText: () => undefined }));
vi.mock('@app/common/hooks/use-media-query', () => ({ useViewportMinWidth: () => false }));

afterEach(cleanup);

const prefix = SharedComponentsSelectors.AccountCardBalanceText;

describe('AccountCard: Total balance', () => {
  it('a failed read: "Balance unknown", the reason with the origin only, and Try again', () => {
    const retry = vi.fn();
    state.retry = retry;
    state.totalBalance = {
      state: 'error',
      errorMessage:
        'Bitcoin API (https://api.ordpool.space/api/address/bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh/txs): HTTP 503',
    };
    render(<AccountCard />);
    expect(screen.getByTestId(`${prefix}-unknown`).textContent).toBe('Balance unknown');
    expect(screen.getByTestId(`${prefix}-reason`).textContent).toBe(
      'Reason: Bitcoin API (https://api.ordpool.space): HTTP 503'
    );
    expect(document.body.textContent).not.toContain('-.--');
    fireEvent.click(screen.getByTestId(`${prefix}-retry`));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('known: the amount', () => {
    state.totalBalance = { state: 'success', value: createMoney(73_176, 'USD') };
    render(<AccountCard />);
    expect(screen.getAllByTestId(prefix)[0]?.textContent).toBe('$731.76');
    expect(screen.queryByTestId(`${prefix}-unknown`)).toBeNull();
  });

  it('known without a price: the amount in BTC, no dollars and nothing in their place', () => {
    state.totalBalance = { state: 'success', value: createMoney(12_345, 'BTC') };
    render(<AccountCard />);
    expect(screen.getAllByTestId(prefix)[0]?.textContent).toBe('0.00012345\u00a0BTC');
    expect(document.body.textContent).not.toContain('$');
    expect(screen.queryByTestId(`${prefix}-unknown`)).toBeNull();
  });
});
