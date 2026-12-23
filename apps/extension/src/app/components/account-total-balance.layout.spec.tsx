// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { shimmerStyles } from '@leather.io/ui';
import { createMoney } from '@leather.io/utils';

import { AccountTotalBalanceLayout } from './account-total-balance.layout';

// The private-mode text needs the store and a tooltip provider this spec does
// not build; it shows its children when private mode is off.
vi.mock('@app/components/privacy/private-text', () => ({
  PrivateText: ({ children }: { children: ReactNode }) => children,
}));

/* HACK -- Cat21: the account switcher and the recipient list render an
   account's total for every account; an account not read yet or not readable
   is said as such, never blank and never 0. */

afterEach(cleanup);

function shown(): string {
  return document.body.textContent ?? '';
}

describe('AccountTotalBalance', () => {
  it('shows "Not loaded yet" for another account while it is read, never 0 and never empty', () => {
    render(<AccountTotalBalanceLayout balance={{ state: 'loading' }} isCurrent={false} />);
    expect(screen.getByTestId('account-total-balance-loading').textContent).toBe('Not loaded yet');
    expect(shown()).not.toMatch(/\d/);
  });

  it('shows "Scanning addresses" for the active account while it is read', () => {
    render(<AccountTotalBalanceLayout balance={{ state: 'loading' }} isCurrent />);
    expect(screen.getByTestId('account-total-balance-loading').textContent).toBe(
      'Scanning addresses'
    );
  });

  it('shows "Balance unknown" when the read failed, never 0 and never empty', () => {
    render(<AccountTotalBalanceLayout balance={{ state: 'error' }} isCurrent={false} />);
    expect(screen.getByTestId('account-total-balance-unknown').textContent).toBe('Balance unknown');
    expect(shown()).not.toMatch(/\d/);
  });

  it('shows the total once it is read', () => {
    render(
      <AccountTotalBalanceLayout
        balance={{ state: 'known', value: createMoney(12345, 'USD') }}
        isCurrent={false}
      />
    );
    expect(screen.getByTestId('account-total-balance').textContent).toContain('123.45');
  });
});

describe('AccountTotalBalance without a price', () => {
  it('shows the total in BTC and no dollars', () => {
    render(
      <AccountTotalBalanceLayout
        balance={{ state: 'known', value: createMoney(12_345, 'BTC') }}
        isCurrent={false}
      />
    );
    expect(screen.getByTestId('account-total-balance').textContent).toBe('0.00012345\u00a0BTC');
    expect(shown()).not.toContain('$');
  });
});

describe('AccountTotalBalanceLayout: a still reads whole', () => {
  it('"Scanning addresses" and "Not loaded yet" carry no mask that fades the text end', () => {
    for (const isCurrent of [true, false]) {
      render(<AccountTotalBalanceLayout balance={{ state: 'loading' }} isCurrent={isCurrent} />);
      const words = screen.getByTestId('account-total-balance-loading');
      const shimmerClasses = shimmerStyles.split(' ').filter(Boolean);
      expect(shimmerClasses.length).toBeGreaterThan(0);
      expect(shimmerClasses.filter(cls => words.classList.contains(cls))).toEqual([]);
      expect(words.getAttribute('data-state')).toBe('loading');
      cleanup();
    }
  });
});
