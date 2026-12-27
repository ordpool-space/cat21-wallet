// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { SwitchAccountListItem } from '@app/features/dialogs/switch-account-sheet/components/switch-account-list-item';

import { CurrentAccountDisplayer } from './current-account-displayer';

const { params, account } = vi.hoisted(() => ({
  params: new URLSearchParams(),
  account: { fingerprint: 'aabbccdd', accountIndex: 0 },
}));
vi.mock('@app/common/initial-search-params', () => ({ initialSearchParams: params }));
vi.mock('react-redux', () => ({ useSelector: () => account }));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => account }));
vi.mock('@app/store/software-keys/software-key.selectors', () => ({
  selectCurrentAccount: () => account,
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useStacksAccount: () => undefined,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useNativeSegwitPayer: () => undefined,
}));
vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useAccountDisplayName: () => ({ data: 'Account 1', isFetching: false }),
}));
vi.mock('@app/common/hooks/account/use-switch-account', () => ({
  useSwitchAccount: () => ({ handleSwitchAccount: () => undefined }),
}));
vi.mock('@app/common/hooks/use-media-query', () => ({ useWindowMinWidth: () => true }));
vi.mock('@app/store/ui/ui.hooks', () => ({
  useLoading: () => ({ isLoading: false, setIsLoading: () => undefined, setIsIdle: () => null }),
}));
vi.mock('@app/ui/components/account/account-avatar/account-avatar-item', () => ({
  AccountAvatarItem: () => null,
}));
vi.mock('@app/components/account/account-addresses', () => ({ AccountAddresses: () => null }));
// It reads the balance by the addresses of its account.
const readBalance = vi.hoisted(() => vi.fn());
vi.mock('@app/components/account-total-balance', () => ({
  AccountTotalBalance: ({ accountId }: { accountId: { accountIndex: number } }) => {
    readBalance(accountId.accountIndex);
    return null;
  },
}));

function row(accountIndex: number) {
  return screen.getByTestId(
    SettingsSelectors.SwitchAccountItemIndex.replace('[index]', String(accountIndex))
  );
}
function renderList() {
  render(
    <>
      {[0, 1].map(accountIndex => (
        <SwitchAccountListItem
          key={accountIndex}
          accountId={{ fingerprint: account.fingerprint, accountIndex }}
          handleClose={() => undefined}
        />
      ))}
    </>
  );
  expect(row(1).textContent).toContain('Account 1');
}

beforeEach(() => {
  params.delete('tabId');
  readBalance.mockReset();
});
afterEach(cleanup);

it('the account of the connect window stands without its balance', () => {
  params.set('tabId', '7');
  render(<CurrentAccountDisplayer onSelectAccount={() => undefined} />);
  expect(row(0).textContent).toContain('Account 1');
  expect(readBalance.mock.calls).toEqual([]);
});

it('the account list reads no balance in the window of a site', () => {
  params.set('tabId', '7');
  renderList();
  expect(readBalance.mock.calls).toEqual([]);
});

it('the account list reads every balance in a page of the wallet', () => {
  renderList();
  expect(readBalance.mock.calls).toEqual([[0], [1]]);
});
