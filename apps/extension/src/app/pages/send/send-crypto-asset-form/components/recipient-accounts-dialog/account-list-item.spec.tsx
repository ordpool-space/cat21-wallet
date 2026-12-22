// @vitest-environment jsdom
import type { ReactNode } from 'react';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AccountListItem } from './account-list-item';

/* HACK -- Cat21: in the Bitcoin form's recipient list only the active account
   shows the form's state; every other account, and every account on the STX
   and SIP-10 forms, shows its total. Both labels, the store,
   the form and the account hooks are mocked as the row's collaborators; the
   row layout prints the label it is given. */

const setFieldValue = vi.hoisted(() => vi.fn());

vi.mock('react-redux', () => ({
  useSelector: () => ({ fingerprint: 'f', accountIndex: 1 }),
}));
vi.mock('formik', () => ({
  useFormikContext: () => ({ setFieldValue, values: { symbol: 'BTC' } }),
}));
vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useAccountDisplayName: () => ({ data: 'Account' }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useNativeSegwitPayer: () => () => ({ address: 'bc1q-account' }),
}));
vi.mock('@app/components/account/account-addresses', () => ({ AccountAddresses: () => null }));
vi.mock('@app/ui/components/account/account-avatar/account-avatar-item', () => ({
  AccountAvatarItem: () => null,
}));
vi.mock('@app/components/account/account-list-item.layout', () => ({
  AccountListItemLayout: ({
    balanceLabel,
    onSelectAccount,
  }: {
    balanceLabel: ReactNode;
    onSelectAccount(): void;
  }) => (
    <button type="button" data-testid="row" onClick={onSelectAccount}>
      {balanceLabel}
    </button>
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

afterEach(() => {
  cleanup();
  setFieldValue.mockClear();
});

function renderRow(accountIndex: number, isBitcoinSend: boolean) {
  render(
    <AccountListItem
      accountId={{ fingerprint: 'f', accountIndex }}
      stacksAccount={{
        type: 'ledger',
        fingerprint: 'f',
        accountIndex,
        index: accountIndex,
        address: 'SP-account',
        stxPublicKey: '',
        dataPublicKey: '',
      }}
      onClose={() => undefined}
      isBitcoinSend={isBitcoinSend}
    />
  );
}

describe('AccountListItem in the recipient list', () => {
  it('the active account shows the send form state on the Bitcoin form', () => {
    renderRow(1, true);
    expect(screen.getByTestId('row').textContent).toBe('send form state');
  });

  it('other accounts keep their total', () => {
    renderRow(2, true);
    expect(screen.getByTestId('row').textContent).toBe('total 2');
  });

  // The mocked form says "BTC": a token may call itself that.
  it('the active account keeps its total on a Stacks form, whatever the token is called', () => {
    renderRow(1, false);
    expect(screen.getByTestId('row').textContent).toBe('total 1');
  });

  it('picking an account fills in the address of the form that is open', () => {
    renderRow(2, true);
    screen.getByTestId('row').click();
    expect(setFieldValue).toHaveBeenCalledWith('recipient', 'bc1q-account', false);
  });

  it('a token that calls itself "BTC" still gets a Stacks address', () => {
    renderRow(2, false);
    screen.getByTestId('row').click();
    expect(setFieldValue).toHaveBeenCalledWith('recipient', 'SP-account', false);
  });
});
