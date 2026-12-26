// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type MarketData, createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { TransactionActionsWithSpend } from './transaction-actions-with-spend';

/* HACK -- Cat21: without an STX price the total spend stays in STX, and the
   balance comparison, which compares a fiat total with the STX balance (an
   upstream defect listed for the Stacks removal), is not made. Here the STX
   total exceeds the balance, so a comparison that ran would show the error.
   The fee editor context, the request status and the action row are mocked
   as collaborators. */

const context = vi.hoisted(() => {
  const stub: { marketData: MarketData | null } = { marketData: null };
  return stub;
});

vi.mock('@app/features/fee-editor/fee-editor.context', () => ({
  useFeeEditorContext: () => ({
    // 1 STX available; the request spends 2 STX plus a fee.
    availableBalance: createMoney(1_000_000, 'STX'),
    marketData: context.marketData,
    selectedFee: { txFee: createMoney(10_000, 'STX') },
  }),
}));
vi.mock('../use-rpc-transaction-request', () => ({
  useRpcTransactionRequest: () => ({ status: 'idle' }),
}));
vi.mock('@leather.io/ui', async importOriginal => ({
  ...(await importOriginal<object>()),
  Approver: { Actions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> },
}));

afterEach(cleanup);

describe('TransactionActionsWithSpend', () => {
  it('without a price, shows the total in STX and makes no balance comparison', () => {
    context.marketData = null;
    const { container } = render(
      <TransactionActionsWithSpend
        isLoading={false}
        isSponsored={false}
        shown=""
        txAmount={createMoney(2_000_000, 'STX')}
        onApprove={() => Promise.resolve()}
      />
    );
    expect(screen.getByText('Total spend')).toBeTruthy();
    expect(container.textContent).toContain('STX');
    expect(container.textContent).not.toContain('$');
    expect(screen.queryByText('Available balance insufficient')).toBeNull();
  });

  // Unchanged upstream behaviour with a price: the fiat total (2.01 STX at
  // 1 000 000 USD per STX, in cents) is compared with the micro-STX balance.
  it('with a price, makes the upstream comparison', () => {
    context.marketData = createMarketData(
      createMarketPair('STX', 'USD'),
      createMoney(1_000_000_00, 'USD')
    );
    render(
      <TransactionActionsWithSpend
        isLoading={false}
        isSponsored={false}
        shown=""
        txAmount={createMoney(2_000_000, 'STX')}
        onApprove={() => Promise.resolve()}
      />
    );
    expect(screen.getByText('Available balance insufficient')).toBeTruthy();
  });
});
