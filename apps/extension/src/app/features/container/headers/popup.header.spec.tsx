// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { PopupHeader } from './popup.header';

const mocks = vi.hoisted(() => ({ setIsShowing: vi.fn() }));
vi.mock('@app/common/switch-account/use-switch-account-sheet-context', () => ({
  useSwitchAccountSheet: () => ({
    isShowingSwitchAccount: false,
    setIsShowingSwitchAccount: mocks.setIsShowing,
  }),
}));
vi.mock('@app/features/current-account/current-account-avatar', () => ({
  CurrentAccountAvatar: () => null,
}));
vi.mock('@app/features/current-account/current-account-name', () => ({
  CurrentAccountName: () => 'Account 1',
}));
vi.mock('@app/features/total-balance/total-balance', () => ({ TotalBalance: () => null }));

describe('the account in the header of a popup', () => {
  beforeEach(() => mocks.setIsShowing.mockReset());
  afterEach(cleanup);

  it('opens the account list', () => {
    render(<PopupHeader showSwitchAccount />);
    fireEvent.click(screen.getByText('Account 1'));
    expect(mocks.setIsShowing).toHaveBeenCalledWith(true);
  });

  it('is named and opens nothing while switching is off', () => {
    render(<PopupHeader showSwitchAccount isSwitchAccountOff />);
    fireEvent.click(screen.getByText('Account 1'));
    expect(mocks.setIsShowing).not.toHaveBeenCalled();
  });
});
