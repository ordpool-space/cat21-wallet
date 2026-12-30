// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from 'react';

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
        balance={{
          state: 'known',
          value: { btc: createMoney(120_000, 'BTC'), quote: createMoney(12_345, 'USD') },
        }}
        isCurrent={false}
      />
    );
    expect(screen.getByTestId('account-total-balance').textContent).toBe('120\u00a0000\u00a0sats');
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

describe('AccountTotalBalanceLayout: bitcoin first, dollars below', () => {
  const btc = createMoney(120_000, 'BTC');
  function linesOf(balance: ComponentProps<typeof AccountTotalBalanceLayout>['balance']) {
    const { container } = render(<AccountTotalBalanceLayout balance={balance} isCurrent />);
    const lines = [...(container.firstElementChild?.children ?? [])];
    expect(lines[1]).toBe(screen.getByTestId('account-total-balance-dollars'));
    const texts = lines.map(line => line.textContent);
    cleanup();
    return texts;
  }

  it('has the amount in bitcoin, and below it its value in dollars', () => {
    const value = { btc, quote: createMoney(12_345, 'USD') };
    expect(linesOf({ state: 'known', value })).toEqual(['120\u00a0000\u00a0sats', '$123.45']);
  });

  it('keeps the line of the dollars, empty, in every state without dollars', () => {
    expect(linesOf({ state: 'known', value: { btc, quote: null } })).toEqual([
      '120\u00a0000\u00a0sats',
      '',
    ]);
    expect(linesOf({ state: 'loading' })).toEqual(['Scanning addresses', '']);
    expect(linesOf({ state: 'error' })).toEqual(['Balance unknown', '']);
  });
});
