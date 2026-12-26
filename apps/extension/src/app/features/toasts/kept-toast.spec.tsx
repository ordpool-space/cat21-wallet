// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { resultText } from '@shared/cat21/outcome-unknown';

import { persistor } from '@app/store';

import { KeptToast } from './kept-toast';
import { ToastsProvider } from './toasts-provider';
import { useKeptMessages } from './use-kept-messages';
import { useToast } from './use-toast';

// A window reads the browser session as it starts, and the one of the setup has none.
vi.hoisted(() => Object.assign(chrome.storage, { session: { get: () => Promise.resolve({}) } }));

const wallet = vi.hoisted(() => ({
  account: { fingerprint: 'aa', accountIndex: 0 },
  network: 'mainnet',
  isUnlocked: true,
  isStored: true,
}));
vi.mock('@app/routes/hooks/use-wallet-door', () => ({
  useWalletDoor() {
    if (!wallet.isStored) return 'no wallet';
    return wallet.isUnlocked ? 'open' : 'locked';
  },
}));
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => wallet.account }));
const log = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('@shared/logger', async original => ({ ...(await original<object>()), logger: log }));

const storedWallet = { 'persist:root': { wallets: { ids: ['aa'], entities: { aa: {} } } } };
let browser: ReturnType<typeof browserStorage>;

function sentFrom() {
  return JSON.stringify([wallet.account, wallet.network]);
}
// The one selector it reads is `shownWallet`.
vi.mock('react-redux', async original => ({
  ...(await original<object>()),
  useSelector: () => sentFrom(),
}));

function Page() {
  const toast = useToast();
  return (
    <>
      <KeptToast />
      {['A', 'B'].map(txid => (
        <div key={txid}>
          <button
            onClick={() =>
              toast.keep({ message: 'Open', txids: [txid, `new ${txid}`], sentFrom: sentFrom() })
            }
          >
            keep {txid}
          </button>
          <button onClick={() => toast.endKept(txid)}>end {txid}</button>
          <button onClick={() => toast.endKept(`new ${txid}`)}>end new {txid}</button>
        </div>
      ))}
      <button onClick={() => toast.success('Copied')}>copy</button>
      <button onClick={() => toast.keep({ message: 'Limits', txids: [], limitsOf: 'aa:0' })}>
        keep limits
      </button>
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

// The page brings the store along, which reads the storage as it is loaded and writes its state
// after it. Both end here, in the storage this file started with, and not in that of a test.
beforeAll(async () => {
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true), { timeout: 30_000 });
  await persistor.flush();
  persistor.pause();
  expect(log.error).not.toHaveBeenCalled();
}, 60_000);

beforeEach(() => {
  browser = browserStorage({ local: storedWallet });
  vi.stubGlobal('chrome', { ...chrome, storage: browser.chromeStorage });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  log.error.mockClear();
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
    isStored: true,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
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

/** What each line says: the words, and the transaction to look for. */
function lines() {
  return screen.queryAllByText('Open').map(({ parentElement }) => parentElement?.textContent);
}

it.each(['end B', 'end new B'])('has a line for each of two transactions, and ends each', endB => {
  render(wholeApp());
  press('keep A');
  press('keep B');
  expect(lines()).toEqual(['Opennew A', 'Opennew B']);
  press(endB);
  expect(lines()).toEqual(['Opennew A']);
  press('end A');
  expect(lines()).toEqual([]);
});

it('has one line for the same transaction told twice', () => {
  render(wholeApp());
  press('keep A');
  press('keep A');
  expect(lines()).toEqual(['Opennew A']);
});

it('keeps the second of two lines when the first ends', () => {
  render(wholeApp());
  press('keep A');
  press('keep B');
  press('end A');
  expect(lines()).toEqual(['Opennew B']);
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
  const other = { message: 'Open', txids: ['X', 'Y'], sentFrom: sentFrom() };
  act(() => {
    result.current.keep(other);
    for (const txids of tries)
      result.current.keep({ message: 'Open', txids, sentFrom: sentFrom() });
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

/** The window shows no wallet, and one again later. Between the two it has looked at the storage. */
async function withoutWallet() {
  const { rerender } = render(wholeApp());
  press('keep A');
  wallet.isStored = false;
  await act(async () => {
    rerender(wholeApp());
    await new Promise(resolve => setImmediate(resolve));
  });
  expect(lines()).toEqual([]);
  wallet.isStored = true;
  rerender(wholeApp());
}

it('ends once no wallet is stored any more', async () => {
  await browser.local.api.remove('persist:root');
  await withoutWallet();
  expect(lines()).toEqual([]);
});

it('stays while the wallet is stored that the window does not show', async () => {
  await withoutWallet();
  expect(lines()).toEqual(['Opennew A']);
  expect(log.error).not.toHaveBeenCalled();
});

it('stays when the storage cannot be read, which the log tells by its kind alone', async () => {
  await browser.local.api.remove('persist:root');
  browser.local.before.set('get', () => Promise.reject(new Error('what is stored')));
  await withoutWallet();
  expect(lines()).toEqual(['Opennew A']);
  expect(log.error.mock.calls).toEqual([
    ['The messages stay: the storage could not be read', { error: 'StoredWalletError' }],
  ]);
});

it('stays while the storage gives no answer', async () => {
  await browser.local.api.remove('persist:root');
  browser.local.before.set('get', () => new Promise(() => undefined));
  await withoutWallet();
  expect(lines()).toEqual(['Opennew A']);
});

const elsewhere =
  'The wallet may be on another account or network now. Go back to the one you sent from before you check.';
it.each([
  ['a lock', { isUnlocked: false }, ''],
  ['another account', { account: { fingerprint: 'aa', accountIndex: 1 } }, elsewhere],
  ['another wallet', { account: { fingerprint: 'bb', accountIndex: 0 } }, elsewhere],
  ['another network', { network: 'regtest' }, elsewhere],
] as const)('stays over %s, and names where it belongs', (_, change, addition) => {
  const before = { ...wallet };
  function told() {
    return screen.getByRole('status').textContent;
  }
  const { rerender } = render(wholeApp());
  press('keep A');
  rerender(wholeApp());
  expect(told()).toBe('Opennew AClose');

  // Nothing is shown in a locked wallet, whichever it is.
  Object.assign(wallet, change, { isUnlocked: false });
  rerender(wholeApp());
  expect(told()).toBe('');
  Object.assign(wallet, { isUnlocked: true });
  rerender(wholeApp());
  expect(told()).toBe(`Opennew A${addition}Close`);

  Object.assign(wallet, before);
  rerender(wholeApp());
  expect(told()).toBe('Opennew AClose');
  press('Close');
  expect(told()).toBe('');
});

it.each([
  ['another account', { account: { fingerprint: 'aa', accountIndex: 1 } }, true],
  ['another wallet', { account: { fingerprint: 'bb', accountIndex: 0 } }, true],
  ['another network alone', { network: 'regtest' }, false],
] as const)(
  'limits name their account after %s, and a payment beside them its own',
  (_, change, isOther) => {
    const { rerender } = render(wholeApp());
    press('keep limits');
    press('keep A');
    expect(screen.getByRole('status').textContent).toBe('LimitsOpennew AClose');
    Object.assign(wallet, change);
    rerender(wholeApp());
    const ofLimits =
      'The wallet may be on another account now. Go back to the one these limits are for.';
    expect(screen.getByRole('status').textContent).toBe(
      `Limits${isOther ? ofLimits : ''}Opennew A${elsewhere}Close`
    );
  }
);

it('limits are not stored for a reload, and a payment beside them is', () => {
  const { result } = renderHook(() => useKeptMessages());
  const txid = 'ab'.repeat(32);
  const sent = { message: resultText.sent, txids: [txid], sentFrom: 'ef'.repeat(32) };
  act(() => {
    result.current.keep({ message: 'Limits', txids: [], limitsOf: 'aa:0' });
    result.current.keep(sent);
  });
  expect(result.current.kept).toHaveLength(2);
  expect(renderHook(() => useKeptMessages()).result.current.kept).toEqual([sent]);
});
