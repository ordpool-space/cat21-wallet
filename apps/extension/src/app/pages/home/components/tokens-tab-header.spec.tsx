// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Money } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { TokensTabHeader } from './tokens-tab-header';

/* HACK -- Cat21: Home's available balance in every state it can be in. The
   page state hook is mocked as the header's collaborator, in the shape it
   returns: the available read as a fetch state of `AccountAvailableBalance`,
   and the shared "Try again". */

const state = vi.hoisted(() => {
  const stub: { availableBalance: object; retry(): void; isRetrying: boolean } = {
    availableBalance: { state: 'loading' },
    retry: () => undefined,
    isRetrying: false,
  };
  return stub;
});

vi.mock('../use-home-page-state', () => ({
  useHomePageState: () => ({
    availableBalance: state.availableBalance,
    balanceRetry: { isRetrying: state.isRetrying, retry: state.retry },
    isPrivateMode: false,
    togglePrivateMode: () => undefined,
  }),
}));
vi.mock('@app/ui/components/tooltip/basic-tooltip', () => ({
  BasicTooltip: ({ children }: { children: ReactNode }) => children,
}));

afterEach(cleanup);

function renderHeader() {
  render(
    <MemoryRouter>
      <TokensTabHeader />
    </MemoryRouter>
  );
}

const prefix = HomePageSelectors.AvailableBalance;

function shown(): string {
  return document.body.textContent ?? '';
}

describe('TokensTabHeader: Available', () => {
  it('known: the amount', () => {
    state.availableBalance = {
      state: 'success',
      value: {
        state: 'known',
        value: { btc: createMoney(1_540_000, 'BTC'), quote: createMoney(73_176, 'USD') },
      },
    };
    renderHeader();
    expect(screen.getByTestId(HomePageSelectors.AvailableBalance).textContent).toBe(
      '0.01540000\u00a0BTC'
    );
  });

  it('one unchecked coin: "Unknown", "1 coin could not be checked: <cause>" and Try again', () => {
    const retry = vi.fn();
    state.retry = retry;
    state.availableBalance = {
      state: 'success',
      value: { state: 'unchecked', uncheckedCount: 1, causes: ['cat21-ord answered HTTP 503'] },
    };
    renderHeader();
    expect(screen.getByTestId(`${prefix}-unknown`).textContent).toBe('Unknown');
    expect(screen.getByTestId(`${prefix}-reason`).textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    fireEvent.click(screen.getByTestId(`${prefix}-retry`));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('two unchecked coins: "2 coins could not be checked"', () => {
    state.availableBalance = {
      state: 'success',
      value: {
        state: 'unchecked',
        uncheckedCount: 2,
        causes: ['cat21-ord did not answer', 'cat21-ord has not indexed this coin yet'],
      },
    };
    renderHeader();
    expect(screen.getByTestId(`${prefix}-reason`).textContent).toBe(
      '2 coins could not be checked: cat21-ord did not answer; cat21-ord has not indexed this coin yet'
    );
  });

  it('a failed read: "Balance unknown", the reason with the origin only, and Try again', () => {
    const retry = vi.fn();
    state.retry = retry;
    state.availableBalance = {
      state: 'error',
      errorMessage:
        'Bitcoin API (https://api.ordpool.space/api/address/bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh/utxo): HTTP 503',
    };
    renderHeader();
    expect(screen.getByTestId(`${prefix}-unknown`).textContent).toBe('Balance unknown');
    expect(screen.getByTestId(`${prefix}-reason`).textContent).toBe(
      'Reason: Bitcoin API (https://api.ordpool.space): HTTP 503'
    );
    expect(shown()).not.toContain('bc1q');
    fireEvent.click(screen.getByTestId(`${prefix}-retry`));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('never "$0.00" and never a minus for an unchecked or failed balance', () => {
    for (const availableBalance of [
      { state: 'error', errorMessage: 'Bitcoin API (https://api.ordpool.space): HTTP 503' },
      {
        state: 'success',
        value: { state: 'unchecked', uncheckedCount: 1, causes: ['cat21-ord did not answer'] },
      },
    ]) {
      state.availableBalance = availableBalance;
      renderHeader();
      expect(shown()).toContain('Try again');
      expect(shown()).not.toContain('$');
      expect(shown()).not.toMatch(/-\s*\$|−/u);
      cleanup();
    }
  });
});

describe('TokensTabHeader: bitcoin first, dollars below', () => {
  function linesOf(quote: Money | null) {
    const value = { btc: createMoney(1_540_000, 'BTC'), quote };
    state.availableBalance = { state: 'success', value: { state: 'known', value } };
    renderHeader();
    const amount = screen.getByTestId(HomePageSelectors.AvailableBalance);
    const dollars = screen.getByTestId(HomePageSelectors.AvailableBalanceDollars);
    expect(amount.nextElementSibling).toBe(dollars);
    return [amount.textContent, dollars.textContent];
  }

  it('has the amount in bitcoin, and below it its value in dollars', () => {
    expect(linesOf(createMoney(73_176, 'USD'))).toEqual(['0.01540000\u00a0BTC', '$731.76']);
  });

  it('keeps the line of the dollars, empty, without a price', () => {
    expect(linesOf(null)).toEqual(['0.01540000\u00a0BTC', '']);
  });
});
