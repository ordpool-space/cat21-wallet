// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, render, screen } from '@testing-library/react';

import { RequestPassword } from '@app/components/request-password';
import { TransactionWrapper } from '@app/components/rpc-transaction-request/transaction-wrapper';
import { PopupHeader } from '@app/features/container/headers/popup.header';
import { WelcomeLayout } from '@app/pages/onboarding/welcome/welcome.layout';

vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@app/common/hooks/use-key-actions', () => ({ useKeyActions: () => ({}) }));
vi.mock('@app/store/software-keys/software-key.selectors', async original => ({
  ...(await original<object>()),
  useHasTwoWallets: () => false,
}));
vi.mock('@app/common/switch-account/use-switch-account-sheet-context', () => ({
  useSwitchAccountSheet: () => ({}),
}));
vi.mock('@app/features/current-account/current-account-avatar', () => ({
  CurrentAccountAvatar: () => null,
}));
vi.mock('@app/features/current-account/current-account-name', () => ({
  CurrentAccountName: () => null,
}));
vi.mock('@app/features/total-balance/total-balance', () => ({ TotalBalance: () => null }));

const symbol = '/assets/icons/cat21-icon.svg';

function images() {
  return [...document.images].map(image => image.getAttribute('src'));
}

afterEach(cleanup);

it.each([
  ['the password card', <RequestPassword key="1" onSuccess={vi.fn()} />],
  ['the header of a signing window', <PopupHeader key="2" showSwitchAccount />],
  ['the header of a window without an account', <PopupHeader key="3" />],
  ['the window of a payment request', <TransactionWrapper key="4">request</TransactionWrapper>],
])('%s carries the symbol and the name of the wallet', (_place, element) => {
  render(element, { wrapper: RadixTooltip.Provider });
  expect(screen.getByText('CAT-21 wallet')).toBeDefined();
  expect(images()[0]).toBe(symbol);
});

it('the welcome page says what the wallet is and leads nowhere else', () => {
  render(
    <WelcomeLayout
      isGeneratingWallet={false}
      onSelectConnectLedger={vi.fn()}
      onStartOnboarding={vi.fn()}
      onRestoreWallet={vi.fn()}
      notice={null}
    />
  );
  const headings = screen.getAllByRole('heading').map(heading => heading.textContent);
  // One title for wide and one for narrow windows, the stylesheet shows one.
  expect(headings).toEqual([
    'A wallet for bitcoin and CAT-21 cats',
    'A wallet for bitcoin and CAT-21 cats',
  ]);
  expect(
    screen.getByText(
      'Send and receive bitcoin. Mint, send, sell and bid on cats. Your AI agents can use it too, within the limits you set. This is a hot wallet: your Secret Key is stored in this browser, encrypted with your password.'
    )
  ).toBeDefined();
  expect(screen.getAllByText('CAT-21 wallet').length).toBeGreaterThan(0);
  expect(new Set(images())).toEqual(new Set([symbol]));
  expect(screen.queryAllByRole('link')).toEqual([]);
});
