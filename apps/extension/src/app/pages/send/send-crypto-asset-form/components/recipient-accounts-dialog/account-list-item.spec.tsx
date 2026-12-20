// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AccountListItem } from './account-list-item';

/* HACK -- Cat21: in the recipient list only the active account shows the send
   form's state; every other account keeps its total. Both labels, the store,
   the form and the account hooks are mocked as the row's collaborators; the
   row layout prints the label it is given. */

vi.mock('react-redux', () => ({
  useSelector: () => ({ fingerprint: 'f', accountIndex: 1 }),
}));
vi.mock('formik', () => ({
  useFormikContext: () => ({ setFieldValue: vi.fn(), values: { symbol: 'BTC' } }),
}));
vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useAccountDisplayName: () => ({ data: 'Account' }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useNativeSegwitPayer: () => undefined,
}));
vi.mock('@app/components/account/account-addresses', () => ({ AccountAddresses: () => null }));
vi.mock('@app/ui/components/account/account-avatar/account-avatar-item', () => ({
  AccountAvatarItem: () => null,
}));
vi.mock('@app/components/account/account-list-item.layout', () => ({
  AccountListItemLayout: ({ balanceLabel }: { balanceLabel: ReactNode }) => (
    <div data-testid="row">{balanceLabel}</div>
  ),
}));
vi.mock('@app/components/account-total-balance', () => ({
  AccountTotalBalance: ({ accountId }: { accountId: { accountIndex: number } }) => (
    <span>total {accountId.accountIndex}</span>
  ),
}));
vi.mock('./active-account-send-balance', () => ({
  ActiveAccountSendBalance: () => <span>send form state</span>,
}));

afterEach(cleanup);

function renderRow(accountIndex: number) {
  render(
    <AccountListItem
      accountId={{ fingerprint: 'f', accountIndex }}
      stacksAccount={{
        type: 'ledger',
        fingerprint: 'f',
        accountIndex,
        index: accountIndex,
        address: '',
        stxPublicKey: '',
        dataPublicKey: '',
      }}
      onClose={() => undefined}
    />
  );
}

describe('AccountListItem in the recipient list', () => {
  it('the active account shows the send form state', () => {
    renderRow(1);
    expect(screen.getByTestId('row').textContent).toBe('send form state');
  });

  it('other accounts keep their total', () => {
    renderRow(2);
    expect(screen.getByTestId('row').textContent).toBe('total 2');
  });
});
