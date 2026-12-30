// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { act, cleanup, render, screen } from '@testing-library/react';
import { EndOfRequestSelectors } from '@tests/selectors/requests.selectors';
import { openWindow, scrollToEnd } from '@tests/unit/scrolled-window';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcSignBip322MessageRoute } from './rpc-sign-bip322-message';

const start = {
  origin: 'https://site.example',
  message: 'first',
  address: 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq',
  isLoading: false,
};
const mocks = vi.hoisted(() => ({ request: {}, mode: 'mainnet' }));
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
  useCurrentNetwork: () => ({
    id: mocks.mode,
    name: `The ${mocks.mode}`,
    chain: {
      stacks: { chainId: 1 },
      bitcoin: { mode: mocks.mode, bitcoinUrl: 'https://api.example' },
    },
  }),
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
  openWindow();
  vi.useFakeTimers();
  mocks.request = start;
  mocks.mode = 'mainnet';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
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

describe('the end of what is signed', () => {
  const sentence = 'Scroll down to see the whole request.';
  function reason() {
    const id = sign().getAttribute('aria-describedby');
    return id === null ? null : document.getElementById(id)?.textContent;
  }
  function pass(ms: number) {
    act(() => void vi.advanceTimersByTime(ms));
  }

  it('is seen first, however long the window is open, and a second later it can be signed', () => {
    openWindow({ isInView: false });
    render(page());
    pass(5_000);
    expect(sign().disabled).toBe(true);
    expect(reason()).toBe(sentence);
    act(scrollToEnd);
    expect(screen.queryByText(sentence)).toBeNull();
    expect(reason()).toBeNull();
    pass(999);
    expect(sign().disabled).toBe(true);
    pass(1);
    expect(sign().disabled).toBe(false);
  });

  it('is in the window at once for a short message, which takes the second alone', () => {
    render(page());
    expect(screen.queryByText(sentence)).toBeNull();
    pass(999);
    expect(sign().disabled).toBe(true);
    pass(1);
    expect(sign().disabled).toBe(false);
  });

  it.each([
    ['message', { message: 'second' }],
    ['address', { address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' }],
    ['site', { origin: 'https://other.example' }],
  ])('has to be seen again with another %s', (_, other) => {
    const { rerender } = render(page());
    pass(1_000);
    openWindow({ isInView: false });
    mocks.request = { ...start };
    rerender(page());
    expect(sign().disabled).toBe(false);
    mocks.request = { ...start, ...other };
    rerender(page());
    expect(sign().disabled).toBe(true);
    expect(reason()).toBe(sentence);
  });

  it('stands between the message and the buttons', () => {
    render(page());
    const end = screen.getByTestId(EndOfRequestSelectors.SignMessage);
    expect(screen.getByText('first').compareDocumentPosition(end)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(end.compareDocumentPosition(sign())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

it('names the network of the request when it is not mainnet', () => {
  const { rerender } = render(page());
  expect(screen.queryByText(/^Network:/u)).toBeNull();
  mocks.mode = 'testnet';
  rerender(page());
  expect(screen.getByText(/^Network:/u).textContent).toBe('Network: The testnet');
});
