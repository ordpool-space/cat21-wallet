// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { RpcGetAddresses } from './rpc-get-addresses';

const start = {
  account: { fingerprint: 'f00dbabe', accountIndex: 0 },
  network: 'mainnet',
  origin: 'https://site.example',
};
const mocks = vi.hoisted(() => ({
  current: { account: { fingerprint: '', accountIndex: 0 }, network: '', origin: '' },
}));
vi.mock('./use-get-addresses', () => ({
  useGetAddresses: () => ({ origin: mocks.current.origin, notConnectable: null }),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => mocks.current.account,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({
    id: mocks.current.network,
    name: `The ${mocks.current.network}`,
    chain: { bitcoin: { mode: mocks.current.network, bitcoinUrl: 'https://api.example' } },
  }),
}));
vi.mock('@app/common/switch-account/use-switch-account-sheet-context', () => ({
  useSwitchAccountSheet: () => ({ toggleSwitchAccount: () => undefined }),
}));
vi.mock('@app/features/current-account/current-account-displayer', () => ({
  CurrentAccountDisplayer: () => null,
}));
vi.mock('@app/routes/hooks/use-on-tab-closed', () => ({ useOnOriginTabClose: () => undefined }));
vi.mock('@app/components/favicon-displayer/favicon-displayer', () => ({
  FaviconDisplayer: () => null,
}));

function confirm() {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm' });
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.current = start;
  // jsdom has no layout, so nothing is ever resized.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = () => undefined;
      disconnect = () => undefined;
    }
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['account', { account: { fingerprint: 'f00dbabe', accountIndex: 1 } }],
  ['wallet', { account: { fingerprint: 'deadbeef', accountIndex: 0 } }],
  ['network', { network: 'testnet' }],
  ['site', { origin: 'https://other.example' }],
])('shares another %s only after it was on screen for a second', (_, other) => {
  const { rerender } = render(<RpcGetAddresses />);
  act(() => void vi.advanceTimersByTime(1_000));
  mocks.current = { ...start };
  rerender(<RpcGetAddresses />);
  expect(confirm().disabled).toBe(false);
  mocks.current = { ...start, ...other };
  rerender(<RpcGetAddresses />);
  expect(confirm().disabled).toBe(true);
  act(() => void vi.advanceTimersByTime(1_000));
  expect(confirm().disabled).toBe(false);
});

it('names the network of the request when it is not mainnet', () => {
  const { rerender } = render(<RpcGetAddresses />);
  expect(screen.queryByText(/^Network:/u)).toBeNull();
  mocks.current = { ...start, network: 'testnet' };
  rerender(<RpcGetAddresses />);
  expect(screen.getByText(/^Network:/u).textContent).toBe('Network: The testnet');
});
