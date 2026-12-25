// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { KeptToast } from './kept-toast';
import { ToastsProvider } from './toasts-provider';
import { useKeptMessages } from './use-kept-messages';
import { useToast } from './use-toast';

const wallet = vi.hoisted(() => ({
  account: { fingerprint: 'aa', accountIndex: 0 },
  network: 'mainnet',
  isUnlocked: true,
}));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => wallet.account }));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ id: wallet.network }),
}));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useHasActiveInMemoryWalletSecretKey: () => wallet.isUnlocked,
}));

vi.mock('@app/routes/hooks/use-wallet-door', () => ({
  useWalletDoor: () => (wallet.isUnlocked ? 'open' : 'locked'),
}));
vi.mock('react-redux', () => ({
  useSelector: () => JSON.stringify([wallet.account, wallet.network]),
}));

function Page() {
  const toast = useToast();
  return (
    <>
      <KeptToast />
      {['A', 'B'].map(txid => (
        <div key={txid}>
          <button onClick={() => toast.keep({ message: 'Open', txids: [txid, `new ${txid}`] })}>
            keep {txid}
          </button>
          <button onClick={() => toast.endKept(txid)}>end {txid}</button>
          <button onClick={() => toast.endKept(`new ${txid}`)}>end new {txid}</button>
        </div>
      ))}
      <button
        onClick={() =>
          toast.keep({
            message: 'Sent',
            txids: ['S'],
            sentFrom: JSON.stringify([wallet.account, wallet.network]),
          })
        }
      >
        keep result
      </button>
      <button onClick={() => toast.success('Copied')}>copy</button>
    </>
  );
}

function wholeApp() {
  return (
    <ToastsProvider>
      <Page />
    </ToastsProvider>
  );
}
function pass(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}
function press(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  // The window of the unit tests has a clock of its own and draws no frames.
  Object.assign(window, {
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    requestAnimationFrame: (draw: () => void) => setTimeout(draw, 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });
  Object.assign(wallet, {
    account: { fingerprint: 'aa', accountIndex: 0 },
    network: 'mainnet',
    isUnlocked: true,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('stays until the person closes it, while any other toast goes after two seconds', () => {
  render(wholeApp());
  press('keep A');
  press('copy');
  expect(screen.getAllByText('Copied').length).toBeGreaterThan(0);
  pass(1_900);
  expect(screen.getAllByText('Copied').length).toBeGreaterThan(0);
  pass(200);
  expect(screen.queryAllByText('Copied')).toEqual([]);
  pass(600_000);
  expect(screen.getByRole('status').textContent).toContain('Open');

  press('Close');
  expect(screen.queryByText('Open')).toBeNull();
});

it.each(['end B', 'end new B'])('is said once of two transactions, and ends with both', endB => {
  render(wholeApp());
  press('keep A');
  press('keep A');
  press('keep B');
  expect(screen.getAllByText('Open')).toHaveLength(1);
  press(endB);
  expect(screen.getAllByText('Open')).toHaveLength(1);
  press('end A');
  expect(screen.queryByText('Open')).toBeNull();
});

it('stays when it is another transaction that ends', () => {
  render(wholeApp());
  press('keep A');
  press('end B');
  expect(screen.getByText('Open')).toBeTruthy();
});

it.each<[string, string[][], string]>([
  [
    'the last of a line of replacements',
    [
      ['A', 'B1'],
      ['B1', 'B2'],
    ],
    'B2',
  ],
  [
    'one of two for the same transaction',
    [
      ['A', 'B1'],
      ['A', 'B2'],
    ],
    'B2',
  ],
  [
    'a line that was joined later',
    [
      ['A', 'B1'],
      ['B2', 'C'],
      ['B1', 'B2'],
    ],
    'A',
  ],
])('ends whole with %s, and leaves another line', (_, tries, ended) => {
  const { result } = renderHook(() => useKeptMessages());
  const other = { message: 'Open', txids: ['X', 'Y'] };
  act(() => {
    result.current.keep(other);
    for (const txids of tries) result.current.keep({ message: 'Open', txids });
  });
  expect(result.current.kept).toHaveLength(2);
  act(() => result.current.endKept(ended));
  expect(result.current.kept).toEqual([other]);
});

it('is closed for all transactions at once', () => {
  render(wholeApp());
  press('keep A');
  press('keep B');
  press('Close');
  expect(screen.queryByText('Open')).toBeNull();
});

const changes = [
  ['a lock', { isUnlocked: false }],
  ['another account', { account: { fingerprint: 'aa', accountIndex: 1 } }],
  ['another wallet', { account: { fingerprint: 'bb', accountIndex: 0 } }],
  ['another network', { network: 'regtest' }],
] as const;
it.each(changes)('ends with %s, and does not come back', (_, change) => {
  const before = { ...wallet };
  const { rerender } = render(wholeApp());
  press('keep A');
  rerender(wholeApp());
  expect(screen.getByText('Open')).toBeTruthy();
  Object.assign(wallet, change);
  rerender(wholeApp());
  expect(screen.queryByText('Open')).toBeNull();
  Object.assign(wallet, before);
  rerender(wholeApp());
  expect(screen.queryByText('Open')).toBeNull();
});

it.each(changes)('keeps the result of a send over %s, and nothing beside it', (_, change) => {
  const elsewhere =
    'The wallet may be on another account or network now. Go back to the one you sent from before you check.';
  const before = { ...wallet };
  const { rerender } = render(wholeApp());
  press('keep A');
  press('keep result');
  rerender(wholeApp());
  expect(screen.getByRole('status').textContent).toBe('SentSOpenClose');

  Object.assign(wallet, change);
  rerender(wholeApp());
  // Nothing is shown while the wallet is locked.
  expect(screen.getByRole('status').textContent).toBe(
    wallet.isUnlocked ? `SentS${elsewhere}Close` : ''
  );
  Object.assign(wallet, before);
  rerender(wholeApp());
  expect(screen.getByRole('status').textContent).toBe('SentSClose');
  press('Close');
  expect(screen.getByRole('status').textContent).toBe('');
});
