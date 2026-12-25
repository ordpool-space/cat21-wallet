// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { RpcSignBip322MessageRoute } from './rpc-sign-bip322-message';

const start = {
  origin: 'https://site.example',
  message: 'first',
  address: 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq',
  isLoading: false,
};
const mocks = vi.hoisted(() => ({ request: {} }));
vi.mock('./use-sign-bip322-message', () => ({ useSignBip322Message: () => mocks.request }));
vi.mock('@app/routes/account-gate', () => ({
  AccountGate: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@app/features/container/headers/popup.header', () => ({ PopupHeader: () => null }));
vi.mock('@app/components/no-fees-warning-row', () => ({ NoFeesWarningRow: () => null }));
vi.mock('@app/common/use-wallet-type', () => ({
  useWalletType: () => ({ whenWallet: ({ software }: { software: string }) => software }),
}));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => 'account' }));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { stacks: { url: 'https://stacks.test' } } }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ id: 'mainnet', chain: { stacks: { chainId: 1 } } }),
}));

function page() {
  return (
    <MemoryRouter>
      <RpcSignBip322MessageRoute />
    </MemoryRouter>
  );
}
function sign() {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Sign' });
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.request = start;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each([
  ['message', { message: 'second' }],
  ['address', { address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' }],
  ['site', { origin: 'https://other.example' }],
])('signs with another %s only after it was on screen for a second', (_, other) => {
  const { rerender } = render(page());
  act(() => void vi.advanceTimersByTime(1_000));
  mocks.request = { ...start };
  rerender(page());
  expect(sign().disabled).toBe(false);
  mocks.request = { ...start, ...other };
  rerender(page());
  expect(sign().disabled).toBe(true);
  act(() => void vi.advanceTimersByTime(1_000));
  expect(sign().disabled).toBe(false);
});
