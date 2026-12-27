// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { Tooltip } from '@leather.io/ui';

import { MenuButtons } from './menu-buttons';

const openInNewTab = vi.hoisted(() => vi.fn());
vi.mock('@app/common/utils/open-in-new-tab', () => ({ openInNewTab }));
vi.mock('@app/common/hooks/auth/use-has-keys', () => ({ useHasKeys: () => ({ hasKeys: true }) }));
vi.mock('@app/common/use-wallet-type', () => ({
  useWalletType: () => ({ walletType: 'software' }),
}));
vi.mock('@app/components/app-version', () => ({ AppVersion: () => null }));
const told = vi.hoisted(() => vi.fn());
vi.mock('@app/features/toasts/use-toast', () => ({
  useToast: () => ({ info: told, error: told }),
}));
const toggled = vi.hoisted(() => vi.fn());
const isOwnStateStored = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock('@app/store/utils/own-state-stored', () => ({ isOwnStateStored }));
vi.mock('@app/store/settings/settings.actions', () => ({
  useToggleNotificationsEnabled: () => toggled,
}));
vi.mock('@app/store/settings/settings.selectors', () => ({
  useIsNotificationsEnabled: () => false,
}));

beforeEach(() => {
  render(
    <Tooltip.Provider>
      <MemoryRouter>
        <MenuButtons />
      </MemoryRouter>
    </Tooltip.Provider>
  );
});
afterEach(() => {
  cleanup();
  openInNewTab.mockReset();
  told.mockReset();
  toggled.mockReset();
});

test('Help opens the issues page of this wallet and says what never to send', () => {
  const help = screen.getByTestId(SettingsSelectors.GetSupportMenuItem);
  expect(help.textContent).toBe('HelpNever send anyone your Secret Key.');
  fireEvent.click(help);
  expect(openInNewTab.mock.calls).toEqual([
    ['https://github.com/ordpool-space/cat21-wallet/issues'],
  ]);
});

test('Feedback opens the issues page of this wallet and says what never to send', () => {
  const feedback = screen.getByTestId(SettingsSelectors.FeedbackMenuItem);
  expect(feedback.textContent).toBe('FeedbackNever send anyone your Secret Key.');
  fireEvent.click(feedback);
  expect(openInNewTab.mock.calls).toEqual([
    ['https://github.com/ordpool-space/cat21-wallet/issues'],
  ]);
});

test.each([
  [true, 'Notifications enabled', 1],
  [false, 'This setting was not saved.', 2],
])('a change of the notifications stays when it is stored: %s', async (isStored, says, turns) => {
  isOwnStateStored.mockResolvedValue(isStored);
  await act(async () => {
    fireEvent.click(screen.getByTestId(SettingsSelectors.ToggleNotifications));
    await Promise.resolve();
  });
  expect(told.mock.calls).toEqual([[says]]);
  expect(toggled).toHaveBeenCalledTimes(turns);
});

test('the settings have no page for developers', () => {
  // The mark of a tooltip is a button without a text.
  const names = screen.getAllByRole('button').map(button => button.textContent);
  expect(names.filter(Boolean)).toEqual([
    'Secret Key',
    'Theme',
    'Cat21 Agent Mode',
    'Connected sites',
    'Notification',
    'HelpNever send anyone your Secret Key.',
    'FeedbackNever send anyone your Secret Key.',
  ]);
});
