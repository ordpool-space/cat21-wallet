// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RecipientAccountsSheet } from './recipient-accounts-dialog';

/* HACK -- Cat21: the active account's "Try again" sits above the recipient
   list, outside every pressable row. The sheet, the list and the account
   hooks are mocked as the sheet's collaborators; a row is a button, and the
   notice is a Try again button. */

vi.mock('@leather.io/ui', () => ({
  Sheet: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetHeader: () => null,
}));
vi.mock('react-virtuoso', () => ({
  Virtuoso: ({
    itemContent,
    totalCount,
  }: {
    itemContent(index: number): ReactNode;
    totalCount: number;
  }) => <div>{Array.from({ length: totalCount }, (_unused, index) => itemContent(index))}</div>,
}));
vi.mock('@app/ui/components/virtuoso-wrapper-sheet', () => ({
  VirtuosoWrapperSheet: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useStacksAccounts: () => [
    { fingerprint: 'f', accountIndex: 0, index: 0 },
    { fingerprint: 'f', accountIndex: 1, index: 1 },
  ],
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.ledger', () => ({
  useFilteredBitcoinAccounts: () => [],
}));
vi.mock('./account-list-item', () => ({
  AccountListItem: ({
    accountId,
    isBitcoinSend,
  }: {
    accountId: { accountIndex: number };
    isBitcoinSend: boolean;
  }) => (
    <button type="button" data-testid={`row-${accountId.accountIndex}`}>
      {isBitcoinSend ? 'bitcoin' : 'stacks'}
    </button>
  ),
}));
vi.mock('./active-account-send-balance', () => ({
  ActiveAccountSendBalanceNotice: () => (
    <button type="button" data-testid="active-send-balance-retry">
      Try again
    </button>
  ),
}));

afterEach(cleanup);

function renderSheet(isBitcoinSend: boolean) {
  render(
    <MemoryRouter>
      <RecipientAccountsSheet isBitcoinSend={isBitcoinSend} />
    </MemoryRouter>
  );
}

describe('RecipientAccountsSheet', () => {
  it('on a Stacks form there is no BTC reason and no Try again, and the rows know', () => {
    renderSheet(false);
    expect(screen.getByTestId('row-0').textContent).toBe('stacks');
    expect(screen.getByTestId('row-1').textContent).toBe('stacks');
    expect(screen.queryByTestId('active-send-balance-retry')).toBeNull();
  });

  it('Try again sits outside the pressable rows, above them', () => {
    renderSheet(true);
    expect(screen.getByTestId('row-0').textContent).toBe('bitcoin');
    const retry = screen.getByTestId('active-send-balance-retry');
    expect(retry.parentElement?.closest('button')).toBeNull();
    for (const index of [0, 1]) {
      const row = screen.getByTestId(`row-${index}`);
      expect(row.contains(retry)).toBe(false);
      expect(retry.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});
