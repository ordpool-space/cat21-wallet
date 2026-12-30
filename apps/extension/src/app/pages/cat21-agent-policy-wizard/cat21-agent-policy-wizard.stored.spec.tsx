// @vitest-environment jsdom
/* The limits page closes once its limits are stored, over the real store, redux-persist
   and the service worker's own reader and writer. Mocked: the storage areas and the port
   (`limits-worker.ts`), the names of the accounts. */
import { Provider } from 'react-redux';
import { Link, MemoryRouter, Route, Routes } from 'react-router';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { lockManager } from '@tests/unit/browser-storage';
import { PageAfter, field, renderCatForm, type, wentOnTo } from '@tests/unit/cat-form-page';

import '@tests/unit/jsdom-bytes';

import type { AgentPolicy } from 'ordpool-sdk/core';
import { REHYDRATE } from 'redux-persist';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { resetWallet } from '@leather.io/state';

import { askForLimits, askToSaveLimits } from '@shared/cat21-limits-messages';
import { type AccountLimits, limitsOf } from '@shared/cat21/agent-limits';
import { createKeptBids } from '@shared/cat21/kept-bids';
import {
  AGENT_LIMITS_KEY,
  AGENT_LIMITS_MOVED_KEY,
  AGENT_MODE_OFF_KEY,
  agentModeOffKey,
} from '@shared/storage/agent-limits-keys';
import { clearChromeStorage } from '@shared/storage/goes-with-wallet';
import { persistConfig } from '@shared/storage/redux-persist';
import { walletIdOf } from '@shared/storage/wallet-of-window';

import { KeptToast } from '@app/features/toasts/kept-toast';
import { ToastsProvider } from '@app/features/toasts/toasts-provider';
import { ToastContext } from '@app/features/toasts/use-toast';
import { persistor, store } from '@app/store';
import { userSwitchesAccount } from '@app/store/active/active.slice';
import { makeAgentPolicyDeps } from '@background/cat21/agent-policy-deps';
import {
  type AgentCallWires,
  runAutonomousCat21Call,
} from '@background/cat21/background-agent-call';

import { Cat21AgentPolicyWizard } from './cat21-agent-policy-wizard';

const ROOT = 'persist:root';

// In place before the store is loaded, which reads its storage at once.
const worker = await vi.hoisted(async () => {
  const { createLimitsWorker } = await import('@tests/unit/limits-worker');
  const created = createLimitsWorker();
  Object.assign(globalThis, {
    chrome: {
      storage: created.storage,
      runtime: { sendMessage: () => Promise.resolve(), connect: created.connect },
    },
  });
  return created;
});
const { local, session } = worker;
vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useCurrentAccountDisplayName: () => ({ data: 'Account 1' }),
}));
const toastKeep = vi.fn();
/** The door is open: the store of this spec holds no Secret Key. */
vi.mock('@app/routes/hooks/use-wallet-door', async original => ({
  ...(await original<object>()),
  useWalletDoor: () => 'open',
}));

const account = { fingerprint: 'a1b2c3d4', accountIndex: 0 };
const KEY = 'a1b2c3d4:0';
const OTHER = 'a1b2c3d4:1';
const old: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
const off: AgentPolicy = { ...old, enabled: false };
const OLD_APPLY = 'Your limits could not be saved, so your old limits still apply. Try again.';
const STAYS_OFF = 'Your limits could not be saved, so agent mode stays off. Try again.';
const SAVED_BUT_OFF = 'Your limits were saved, but agent mode stays off. Try again.';
const OFF_FOR_NOW = 'Agent mode is off for now, but this could not be saved. Try again.';
const LIMITS_NOT_CHECKED = 'The wallet could not check whether your limits were saved. Try again.';
const MODE_NOT_CHECKED = 'The wallet could not check whether agent mode is off. Try again.';
const MAY_NOT_LAST =
  'Agent mode is off for now, but this could not be saved and may not last. Stop your agent program, then try again.';
const CHANGED = 'The limits were changed in another window. Check them and save again.';
const NOT_READ = 'Your spending limits could not be read. Try again.';

/** The limits an agent call would meet now. */
function forAnAgent() {
  return worker.limits.readFor(KEY);
}
/** What a whole agent call is checked against now, or what it is refused with. */
async function agentCall(): Promise<unknown> {
  let limits: AgentPolicy | null = null;
  function notReached(): never {
    throw new Error('not reached');
  }
  const wires: AgentCallWires = {
    arrivedAt: Date.now(),
    isUnlocked: () => Promise.resolve(true),
    readUnlockId: () => Promise.resolve('unlock'),
    readWalletId: () => Promise.resolve('wallet'),
    readRoot: () => Promise.resolve(local.data[ROOT]),
    readLimits: accountId => worker.limits.readFor(accountId),
    signerFor: (_expected, _readPolicy, checked) => {
      limits = checked;
      return {
        readAccount: notReached,
        signSilently: notReached,
        signBidInputs: notReached,
        signOrderbookSessionMessage: notReached,
        confirmPolicy: notReached,
      };
    },
    changeMark: notReached,
    spentToday: notReached,
    spentBeside: notReached,
    fetchCat: notReached,
    availableUtxos: notReached,
    touchedAmong: notReached,
    contentPorts: notReached,
    earlierTries: { holdingUpAgent: notReached, holdingUpAgentNow: notReached },
    sendTransaction: notReached,
    noteTransaction: notReached,
    bidPoster: notReached,
    keptBids: createKeptBids(),
    askPublisher: notReached,
  };
  const recipient = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
  const answer = await runAutonomousCat21Call(
    { type: 'cat21_mint', payload: { recipient, feeRate: 2, mode: 'autonomous' } },
    wires
  );
  return limits ?? answer.value;
}
const AGENT_IS_OFF = { reason: 'agent-disabled', detail: 'agent mode is off' };

/** The limits a page of the wallet reads now. */
async function inAPage() {
  return limitsOf(await askForLimits(worker.connect), KEY);
}
/** What a page says to a mint the person makes. */
async function manualMint() {
  const limits = await inAPage();
  const { evaluateAgentPolicy } = makeAgentPolicyDeps({
    limits: () => limits,
    spentToday: () => 0,
    getOwnAddresses: () => ['bc1qown'],
  });
  return evaluateAgentPolicy({ recipient: 'bc1qown', feeRate: 2 });
}
/** Saves `limits` in another window, which was opened with `openedWith`. */
function saveElsewhere(limits: AgentPolicy, openedWith: AccountLimits) {
  return askToSaveLimits(worker.connect, { accountId: KEY, limits, openedWith });
}
/** redux-persist writes one part of the state per tick of its timer. */
function persistorWrites() {
  return new Promise(resolve => setTimeout(resolve, 60));
}
/** Further changes in this page, each of which writes its whole root. */
async function otherChanges() {
  for (const accountIndex of [1, 0]) {
    act(() => void store.dispatch(userSwitchesAccount({ ...account, accountIndex })));
    await act(() => persistor.flush());
    await persistorWrites();
  }
}
/** Limits in the state of the store, as an older version left them. */
function limitsInTheStore(limits: AgentPolicy) {
  const agentPolicy = { policies: { [KEY]: limits }, spentToday: {} };
  act(
    () => void store.dispatch({ type: REHYDRATE, key: persistConfig.key, payload: { agentPolicy } })
  );
}
function click(testId: string) {
  return act(async () => {
    fireEvent.click(screen.getByTestId(testId));
    await Promise.resolve();
  });
}
function save() {
  return click('cat21-agent-policy-save');
}
function openPage() {
  renderCatForm(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <ToastContext.Provider
          value={{
            error: vi.fn(),
            info: vi.fn(),
            success: vi.fn(),
            kept: [],
            keep: toastKeep,
            endKept: vi.fn(),
            closeKept: vi.fn(),
            promise: (promise: Promise<unknown>) => promise,
          }}
        >
          <Cat21AgentPolicyWizard />
        </ToastContext.Provider>
      </QueryClientProvider>
    </Provider>
  );
}
/** Opens the page and waits for its form. */
async function open() {
  openPage();
  await screen.findByTestId('cat21-agent-policy-form');
}
/** Opens the page as the wallet shows it: its own messages above, and a way to another page. */
async function openInTheWallet(until = 'cat21-agent-policy-form') {
  // jsdom draws nothing, and the messages wait for the next frame.
  // `window` is an object of its own here, so `vi.stubGlobal` does not reach it.
  Object.assign(window, {
    requestAnimationFrame: (draw: () => void) => setTimeout(draw, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });
  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient()}>
        <ToastsProvider>
          <KeptToast />
          <MemoryRouter initialEntries={['/before', '/limits']} initialIndex={1}>
            <Link to="/another">Another page</Link>
            <Routes>
              <Route path="/limits" element={<Cat21AgentPolicyWizard />} />
              <Route path="*" element={<PageAfter />} />
            </Routes>
          </MemoryRouter>
        </ToastsProvider>
      </QueryClientProvider>
    </Provider>
  );
  await screen.findByTestId(until);
}
function startWith(limits: unknown) {
  worker.storeLimits(limits === undefined ? {} : { [KEY]: limits });
}
/** What is kept until the person closes it, for the account of this page. */
function stays(message: string) {
  return { message, txids: [], limitsOf: KEY };
}
function notSaved() {
  return screen.queryByTestId('cat21-agent-policy-not-saved')?.textContent;
}
function besideOf(name: string) {
  return screen.queryByTestId(`cat21-agent-policy-stored-${name}`)?.textContent;
}
function tighter() {
  type('Per-action cap (sat)', '1234');
}
function onOrOff() {
  fireEvent.click(field('Agent mode enabled'));
}
/** The next write of the limits waits. */
function holdTheNextWrite() {
  const held: Parameters<(typeof local.writes)[number]>[0][] = [];
  local.writes.push(write => void held.push(write));
  return {
    async end() {
      await waitFor(() => expect(held).toHaveLength(1));
      held[0].store();
      held[0].done();
    },
    async fail() {
      await waitFor(() => expect(held).toHaveLength(1));
      held[0].fail();
    },
  };
}
/** A write that is stored, also while storage is full for the others. */
function takes(write: Parameters<(typeof local.writes)[number]>[0]) {
  write.store();
  write.done();
}
/** No write of the limits is stored, however often it is tried, until `storageWorks`. */
function writesFail() {
  local.isFull = true;
}
function storageWorks() {
  local.isFull = false;
}
function noAnswer() {
  return new Promise<never>(() => undefined);
}
function readFails() {
  local.read = () => Promise.reject(new Error('no answer'));
}
/** Reads answer until the limits are to be written, and then no more. */
function readFailsAfterTheWrite({ isStored }: { isStored: boolean }) {
  local.writes.push(write => {
    readFails();
    if (!isStored) return write.fail();
    write.store();
    write.done();
  });
}

beforeAll(async () => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  store.dispatch(userSwitchesAccount(account));
  await persistor.flush();
});
beforeEach(() => {
  toastKeep.mockReset();
  for (const area of [local, session]) {
    area.writes = [];
    area.isFull = false;
    area.read = null;
  }
  session.data = {};
  worker.isAnswering = true;
  worker.restart();
});
afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  await persistor.flush();
});

describe('the limits form closes once the limits are stored', () => {
  it.each([
    ['tighter limits', tighter, { maxSpendPerActionSats: 1_234 }],
    ['agent mode off', onOrOff, { enabled: false }],
  ])('%s: it is open until then, and once it is closed they are there', async (_, edit, wanted) => {
    startWith(old);
    const write = holdTheNextWrite();
    await open();
    edit();
    await save();
    await persistorWrites();
    expect(local.data[AGENT_LIMITS_KEY]).toMatchObject({ accounts: { [KEY]: old } });
    expect(wentOnTo()).toBeNull();
    expect(screen.getByTestId<HTMLButtonElement>('cat21-agent-policy-save').disabled).toBe(true);

    // What is stored at the moment the form closes.
    let storedAtClose: unknown = null;
    await write.end();
    await waitFor(() => {
      expect(wentOnTo()?.pathname).toBe('/before');
      storedAtClose ??= local.data[AGENT_LIMITS_KEY];
    });
    expect(storedAtClose).toMatchObject({ accounts: { [KEY]: { ...old, ...wanted } } });
    expect(notSaved()).toBeUndefined();
  });

  it('the first limits of an account are there once it is closed', async () => {
    startWith(undefined);
    await open();
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await forAnAgent()).toMatchObject({ enabled: true, maxSpendPerActionSats: 10_000 });
  });
});

describe('limits that are not stored', () => {
  it.each([
    ['old limits', old, tighter, OLD_APPLY],
    ['old limits with agent mode off', off, tighter, STAYS_OFF],
    ['agent mode off, turned on', off, onOrOff, STAYS_OFF],
    ['no limits', undefined, tighter, STAYS_OFF],
    ['no limits, agent mode unticked', undefined, onOrOff, STAYS_OFF],
    ['agent mode on, turned off', old, onOrOff, OFF_FOR_NOW],
  ])(
    'a write that fails, %s: the form stays and says what applies',
    async (_, before, edit, text) => {
      startWith(before);
      writesFail();
      await open();
      edit();
      const typed = field('Per-action cap (sat)').value;
      const ticked = field('Agent mode enabled').checked;
      await save();
      await waitFor(() => expect(notSaved()).toBe(text));
      expect(wentOnTo()).toBeNull();
      expect(field('Per-action cap (sat)').value).toBe(typed);
      expect(field('Agent mode enabled').checked).toBe(ticked);
      // The page and an agent go on with the same limits.
      const applies = text === OFF_FOR_NOW ? off : (before ?? 'none');
      expect(await inAPage()).toEqual(applies);
      expect(await forAnAgent()).toEqual(applies);
      expect(await agentCall()).toEqual(applies === old ? old : AGENT_IS_OFF);

      // The same form once more, with a storage that works.
      storageWorks();
      const write = holdTheNextWrite();
      await save();
      await act(() => persistorWrites());
      expect(notSaved()).toBeUndefined();
      await write.end();
      await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
      expect(await forAnAgent()).toMatchObject({
        maxSpendPerActionSats: Number(typed),
        enabled: ticked,
      });
    }
  );

  it('a write without an answer: the form says so after 5 s and can be sent again', async () => {
    startWith(old);
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    local.writes.push(() => undefined);
    tighter();
    await save();
    await act(() => vi.advanceTimersByTimeAsync(4_999));
    expect(notSaved()).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(notSaved()).toBe(OLD_APPLY);
    expect(wentOnTo()).toBeNull();
    expect(await inAPage()).toEqual(old);
    expect(screen.getByTestId<HTMLButtonElement>('cat21-agent-policy-save').disabled).toBe(false);
  });

  it('a write that ends late: nothing is written after it', async () => {
    startWith(old);
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const write = holdTheNextWrite();
    writesFail();
    onOrOff();
    await save();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(notSaved()).toBe(OFF_FOR_NOW);
    storageWorks();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    vi.useRealTimers();
    await act(() => write.end());
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);

    // Opened again, the form says what is stored now.
    cleanup();
    await open();
    expect(field('Agent mode enabled').checked).toBe(false);
  });

  it('other limits read back: the form says so and the page goes by them', async () => {
    startWith(old);
    const storedNow = { ...old, maxSpendPerActionSats: 5 };
    local.writes.push(write => {
      startWith(storedNow);
      write.done();
    });
    await open();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(CHANGED));
    expect(wentOnTo()).toBeNull();
    expect(await inAPage()).toEqual(storedNow);
    expect(await manualMint()).toMatchObject({ allowed: false });
    expect(await agentCall()).toEqual(storedNow);
  });

  it('an entry an agent call cannot read stays off, and the page signs nothing by hand', async () => {
    startWith({ enabled: true });
    writesFail();
    await open();
    expect(screen.getByTestId('cat21-agent-policy-unreadable').textContent).toBe(
      'Your spending limits could not be read. Check these and save them.'
    );
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(STAYS_OFF));
    expect(wentOnTo()).toBeNull();
    expect(screen.queryByTestId('cat21-agent-policy-unreadable')).toBeNull();
    expect(await manualMint()).toEqual({ allowed: false, reason: 'policy-unreadable' });
    expect(await agentCall()).toMatchObject({ reason: 'agent-disabled' });
  });

  it.each([
    ['agent mode turned on', off, onOrOff, STAYS_OFF],
    ['looser limits', old, () => type('Per-action cap (sat)', '400000'), OLD_APPLY],
    ['tighter limits', old, tighter, OLD_APPLY],
    ['the first limits', undefined, tighter, STAYS_OFF],
  ])('%s, not saved: further changes in the page leave it so', async (_, before, edit, text) => {
    startWith(before);
    writesFail();
    await open();
    edit();
    const typed = field('Per-action cap (sat)').value;
    await save();
    await waitFor(() => expect(notSaved()).toBe(text));
    expect(field('Per-action cap (sat)').value).toBe(typed);
    await otherChanges();
    expect(await forAnAgent()).toEqual(before ?? 'none');
    expect(await agentCall()).toEqual(before?.enabled ? before : AGENT_IS_OFF);
    expect(await inAPage()).toEqual(before ?? 'none');
  });

  it('it saves the limits of this one account and nothing else', async () => {
    const damaged = { enabled: true };
    worker.storeLimits({ [KEY]: old, [OTHER]: damaged }, [KEY, OTHER]);
    const root = local.data[ROOT];
    await open();
    tighter();
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(local.data[AGENT_LIMITS_KEY]).toEqual({
      accounts: { [KEY]: { ...old, maxSpendPerActionSats: 1_234 }, [OTHER]: damaged },
      toCheck: [OTHER],
      othersUnreadable: false,
      of: local.data[AGENT_LIMITS_MOVED_KEY],
      revision: expect.any(String),
    });
    expect(local.data[ROOT]).toEqual(root);
  });

  it('an entry that cannot be read is kept as it is', async () => {
    startWith({ enabled: true });
    writesFail();
    await open();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(STAYS_OFF));
    await otherChanges();
    expect(local.data[AGENT_LIMITS_KEY]).toMatchObject({ accounts: { [KEY]: { enabled: true } } });
    expect(await forAnAgent()).toBe('unreadable');
    expect(await manualMint()).toEqual({ allowed: false, reason: 'policy-unreadable' });
  });

  it.each([
    ['fails', () => writesFail()],
    [
      'has no answer',
      () => {
        storageWorks();
        readFailsAfterTheWrite({ isStored: false });
      },
    ],
  ])('turned off once, it stays off when looser limits are not saved: %s', async (_, meets) => {
    startWith(old);
    await open();
    writesFail();
    onOrOff();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));

    onOrOff();
    type('Per-action cap (sat)', '400000');
    meets();
    await save();
    await waitFor(() => expect(local.writes).toHaveLength(0));
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    expect(field('Per-action cap (sat)').value).toBe('400000');
    local.read = null;
    storageWorks();
    await otherChanges();
    worker.restart();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(await forAnAgent()).toEqual(off);

    // Turned on again and stored: from here on it goes by what is stored.
    cleanup();
    await open();
    expect(field('Agent mode enabled').checked).toBe(false);
    onOrOff();
    type('Per-action cap (sat)', '400000');
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    const on = { ...old, maxSpendPerActionSats: 400_000 };
    expect(await agentCall()).toEqual(on);
    cleanup();
    await open();
    tighter();
    writesFail();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OLD_APPLY));
    await otherChanges();
    expect(await agentCall()).toEqual(on);
  });

  it('turned off without an answer, it stays off when turning it on is not saved', async () => {
    startWith(old);
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    worker.isAnswering = false;
    onOrOff();
    await save();
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(notSaved()).toBe(MODE_NOT_CHECKED);
    vi.useRealTimers();

    // The answer was missing, not the save: agent mode is held off.
    worker.isAnswering = true;
    writesFail();
    await saveElsewhere(off, old);
    onOrOff();
    type('Per-action cap (sat)', '400000');
    writesFail();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it('other limits saved with agent mode off never bring it on', async () => {
    startWith(off);
    await open();
    startWith(old);
    writesFail();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it.each([
    ['the limits it was turned off with', false],
    ['limits changed while it was off', true],
  ])('turned off and stored, then not turned on: off, with %s', async (_, isChanged) => {
    startWith(old);
    async function saveAndClose(change: () => void) {
      await open();
      change();
      await save();
      await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
      cleanup();
    }
    await saveAndClose(onOrOff);
    if (isChanged) await saveAndClose(tighter);
    const stored = { ...off, ...(isChanged && { maxSpendPerActionSats: 1_234 }) };
    expect(await forAnAgent()).toEqual(stored);

    await open();
    onOrOff();
    type('Per-action cap (sat)', '400000');
    writesFail();
    await save();
    await waitFor(() => expect(notSaved()).toBe(STAYS_OFF));
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(await forAnAgent()).toEqual(stored);
  });

  it('a person who has gone to another account meanwhile stays on its form', async () => {
    startWith(old);
    const write = holdTheNextWrite();
    await open();
    tighter();
    await save();
    act(() => void store.dispatch(userSwitchesAccount({ ...account, accountIndex: 1 })));
    await act(() => write.end());
    await waitFor(async () =>
      expect(await forAnAgent()).toMatchObject({ maxSpendPerActionSats: 1_234 })
    );
    expect(wentOnTo()).toBeNull();
    expect(await screen.findByTestId('cat21-agent-policy-form')).toBeTruthy();
    expect(toastKeep).not.toHaveBeenCalled();
    act(() => void store.dispatch(userSwitchesAccount(account)));
  });

  it('a person who has gone to another page meanwhile stays there, and the limits are stored', async () => {
    startWith(old);
    const write = holdTheNextWrite();
    await openInTheWallet();
    tighter();
    await save();
    fireEvent.click(screen.getByText('Another page'));
    expect(wentOnTo()?.pathname).toBe('/another');
    await act(() => write.end());
    await waitFor(async () =>
      expect(await forAnAgent()).toEqual({ ...old, maxSpendPerActionSats: 1_234 })
    );
    await act(persistorWrites);
    expect(wentOnTo()?.pathname).toBe('/another');
  });

  it('not stored after the person has gone to another page: that page shows it', async () => {
    startWith(old);
    const write = holdTheNextWrite();
    await openInTheWallet();
    tighter();
    await save();
    fireEvent.click(screen.getByText('Another page'));
    expect(screen.queryAllByText(OLD_APPLY)).toHaveLength(0);
    await act(() => write.fail());
    expect(await screen.findByText(OLD_APPLY)).toBeTruthy();
    expect(wentOnTo()?.pathname).toBe('/another');
    expect(await forAnAgent()).toEqual(old);
    // Longer than the two seconds of any other message.
    await act(() => new Promise(resolve => setTimeout(resolve, 2_200)));
    expect(screen.getByTestId('kept-toast').textContent).toBe(`${OLD_APPLY}Close`);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(OLD_APPLY)).toBeNull();
  });

  it('agent mode not surely off after the person has gone to another page: that page shows it', async () => {
    startWith(old);
    readFails();
    await openInTheWallet('cat21-agent-policy-turn-off');
    local.read = null;
    const held: (() => void)[] = [];
    session.writes.push(write => void held.push(() => write.fail()));
    writesFail();
    await click('cat21-agent-policy-turn-off');
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(screen.getByText('Another page'));
    act(() => held[0]());
    expect(await screen.findByText(MAY_NOT_LAST)).toBeTruthy();
    await act(() => new Promise(resolve => setTimeout(resolve, 2_200)));
    expect(screen.getByTestId('kept-toast').textContent).toBe(`${MAY_NOT_LAST}Close`);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(MAY_NOT_LAST)).toBeNull();
  });

  it('a person who has left the page is told on the page they are on', async () => {
    startWith(old);
    const write = holdTheNextWrite();
    await open();
    tighter();
    await save();
    fireEvent.click(screen.getByText('Cancel'));
    expect(wentOnTo()?.pathname).toBe('/before');
    await write.fail();
    await waitFor(() => expect(toastKeep).toHaveBeenCalledWith(stays(OLD_APPLY)));
    expect(toastKeep).toHaveBeenCalledTimes(1);
  });
});

describe('limits that are stored while agent mode stays off', () => {
  it('the form says both, and the second try turns it on', async () => {
    startWith(old);
    local.data[agentModeOffKey(KEY)] = true;
    await open();
    onOrOff();
    tighter();
    local.writes.push(
      write => {
        write.store();
        write.done();
      },
      write => write.fail()
    );
    await save();
    await waitFor(() => expect(notSaved()).toBe(SAVED_BUT_OFF));
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    worker.restart();
    expect(await forAnAgent()).toEqual({ ...off, maxSpendPerActionSats: 1_234 });

    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await agentCall()).toEqual({ ...old, maxSpendPerActionSats: 1_234 });
  });
});

describe('limits that are stored while agent mode is only held off', () => {
  it('the form says "for now", and that it stays off once that is stored', async () => {
    startWith(old);
    session.data = { [AGENT_MODE_OFF_KEY]: [KEY] };
    writesFail();
    await open();
    await act(persistorWrites);
    expect(field('Agent mode enabled').checked).toBe(false);
    onOrOff();
    tighter();
    local.writes.push(takes);
    session.writes.push(write => write.fail());
    await save();
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    expect(local.data[AGENT_LIMITS_KEY]).toMatchObject({
      accounts: { [KEY]: { ...old, maxSpendPerActionSats: 1_234 } },
    });
    expect(await agentCall()).toEqual(AGENT_IS_OFF);

    storageWorks();
    await agentCall();
    await waitFor(() => expect(notSaved()).toBe(SAVED_BUT_OFF));
    session.data = {};
    worker.restart();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);

    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await agentCall()).toEqual({ ...old, maxSpendPerActionSats: 1_234 });
  });
});

describe('agent mode turned off that cannot be stored', () => {
  it('at the first try: it is stored with the second, and the form closes', async () => {
    startWith(old);
    await open();
    local.writes.push(write => write.fail());
    onOrOff();
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(local.data).toMatchObject({ [agentModeOffKey(KEY)]: true });
    worker.restart();
    expect(await forAnAgent()).toEqual(off);
  });

  it('nor held: it is off for now all the same', async () => {
    startWith(old);
    await open();
    session.writes.push(write => write.fail());
    writesFail();
    onOrOff();
    await save();
    await waitFor(() => expect(notSaved()).toBe(MAY_NOT_LAST));
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it.each([
    ['by its next tries', () => agentCall()],
    ['by the person', () => save()],
  ])(
    'neither storage takes it, then one, then both, %s: each with its sentence',
    async (_, again) => {
      startWith(old);
      await open();
      session.isFull = true;
      writesFail();
      onOrOff();
      await save();
      await waitFor(() => expect(notSaved()).toBe(MAY_NOT_LAST));

      session.isFull = false;
      await again();
      await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
      expect(session.data[AGENT_MODE_OFF_KEY]).toEqual([KEY]);

      storageWorks();
      await again();
      await waitFor(() => expect(notSaved()).toBeUndefined());
      await waitFor(() => expect(local.data[agentModeOffKey(KEY)]).toBe(true));
      worker.restart();
      expect(await agentCall()).toEqual(AGENT_IS_OFF);
    }
  );

  it('off is stored by a later try and another value is not: the form says so until it is', async () => {
    startWith(old);
    await open();
    writesFail();
    onOrOff();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    storageWorks();
    await agentCall();
    await waitFor(() => expect(notSaved()).toBe(STAYS_OFF));
    expect(await forAnAgent()).toEqual(off);

    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await forAnAgent()).toEqual({ ...off, maxSpendPerActionSats: 1_234 });
  });

  it('another sentence stays when agent mode off is stored', async () => {
    startWith(old);
    await open();
    writesFail();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OLD_APPLY));
    storageWorks();
    await act(() => worker.limits.turnOff(KEY));
    expect(local.data[agentModeOffKey(KEY)]).toBe(true);
    expect(notSaved()).toBe(OLD_APPLY);
  });

  it('another account held off changes nothing on this page', async () => {
    startWith(old);
    await open();
    session.isFull = true;
    writesFail();
    onOrOff();
    await save();
    await waitFor(() => expect(notSaved()).toBe(MAY_NOT_LAST));
    session.writes.push(takes);
    await act(() => session.set({ [AGENT_MODE_OFF_KEY]: [OTHER] }));
    await act(persistorWrites);
    expect(session.data[AGENT_MODE_OFF_KEY]).toEqual([OTHER]);
    expect(notSaved()).toBe(MAY_NOT_LAST);
  });

  it('an entry for off that says no changes nothing on this page', async () => {
    startWith(old);
    await open();
    writesFail();
    onOrOff();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    local.writes.push(takes);
    await act(() => local.set({ [agentModeOffKey(KEY)]: false }));
    await act(persistorWrites);
    expect(local.data[agentModeOffKey(KEY)]).toBe(false);
    expect(notSaved()).toBe(OFF_FOR_NOW);
  });

  it('it is held in the memory of the browser, not of the service worker', async () => {
    startWith(old);
    await open();
    writesFail();
    onOrOff();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    worker.restart();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(session.data[AGENT_MODE_OFF_KEY]).toEqual([KEY]);
  });
});

describe('storage does not say whether the limits are stored', () => {
  it.each([
    ['fails', () => Promise.reject(new Error('no answer'))],
    ['gives no answer', noAnswer],
  ])('agent mode turned off, the read %s: it is off and stays off', async (_, read) => {
    startWith(old);
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    local.read = read;
    onOrOff();
    await save();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(notSaved()).toBe(OFF_FOR_NOW);
    expect(wentOnTo()).toBeNull();
    expect(field('Agent mode enabled').checked).toBe(false);
    const call = agentCall();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(await call).toMatchObject({ reason: 'agent-disabled' });
    vi.useRealTimers();

    // A second try says the same, and other changes of this page leave it off.
    readFails();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    local.read = null;
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('no answer'))],
    ['gives no answer', noAnswer],
  ])('tighter limits, the read %s before they are saved: nothing is stored', async (_, read) => {
    startWith(old);
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    local.read = read;
    const asked = worker.asked;
    tighter();
    await save();
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(notSaved()).toBe(LIMITS_NOT_CHECKED);
    expect(worker.asked).toBe(asked);
    vi.useRealTimers();
    local.read = null;
    expect(await forAnAgent()).toEqual(old);
  });

  it('agent mode turned off, the read answers too late: it is off', async () => {
    startWith(old);
    await open();
    const answers: (() => void)[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    local.read = items => new Promise(resolve => void answers.push(() => resolve(items)));
    onOrOff();
    await save();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(notSaved()).toBe(OFF_FOR_NOW);
    answers.forEach(answer => answer());
    vi.useRealTimers();
    local.read = null;
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it('agent mode turned off and the form left with Cancel: it stays off', async () => {
    startWith(old);
    const write = holdTheNextWrite();
    await open();
    onOrOff();
    await save();
    fireEvent.click(screen.getByText('Cancel'));
    await write.end();
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(await forAnAgent()).toEqual(off);
  });

  it('tighter limits are the ones that apply', async () => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: true });
    await open();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    local.read = null;
    expect(await agentCall()).toEqual({ ...old, maxSpendPerActionSats: 1_234 });
  });

  it('after a read without an answer nothing more is written', async () => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: false });
    await open();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    const storedNow = { ...old, maxSpendPerActionSats: 5 };
    startWith(storedNow);
    local.read = null;
    await otherChanges();
    expect(await agentCall()).toEqual(storedNow);
  });

  it('an account that is signed out stays signed out', async () => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: true });
    await open();
    onOrOff();
    await save();
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    cleanup();
    local.read = null;
    store.dispatch(resetWallet());
    await clearChromeStorage(walletIdOf(local.data[ROOT]));
    await persistor.flush();
    await persistorWrites();
    expect(await forAnAgent()).toBe('none');
    expect(await inAPage()).toBe('none');
    store.dispatch(userSwitchesAccount(account));
    await persistor.flush();
  });

  it('"Try again" with limits that are stored by now closes the form', async () => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: true });
    await open();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    expect(field('Per-action cap (sat)').value).toBe('1234');
    local.read = null;
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await manualMint()).toEqual({ allowed: true });
  });

  it('after it, agent mode is turned off at once', async () => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: true });
    await open();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    onOrOff();
    await save();
    await waitFor(() => expect(session.data[AGENT_MODE_OFF_KEY]).toEqual([KEY]));
    local.read = null;
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(wentOnTo()).toBeNull();
  });

  it('after it, agent mode turned off with other limits: they are stored', async () => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: true });
    await open();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    local.read = null;
    onOrOff();
    type('Per-action cap (sat)', '777');
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await forAnAgent()).toEqual({ ...off, maxSpendPerActionSats: 777 });
  });

  it('no limits, agent mode unticked: the form speaks of the limits', async () => {
    startWith(undefined);
    await open();
    session.writes.push(write => write.fail());
    readFails();
    onOrOff();
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
  });

  it('agent mode on, nothing written and nothing read: the form speaks of agent mode', async () => {
    startWith(old);
    await open();
    session.writes.push(write => write.fail());
    readFails();
    onOrOff();
    await save();
    await waitFor(() => expect(notSaved()).toBe(MODE_NOT_CHECKED));
  });

  it('"Try again" with other values saves those', async () => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: true });
    await open();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    local.read = null;
    type('Per-action cap (sat)', '777');
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await agentCall()).toEqual({ ...old, maxSpendPerActionSats: 777 });
  });

  it('the form opened again reads storage first and shows only what is there', async () => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: false });
    await open();
    tighter();
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    cleanup();

    openPage();
    expect(screen.getByTestId('cat21-agent-policy-reading').textContent).toBe(
      'Checking your spending limits…'
    );
    await waitFor(() =>
      expect(screen.getByTestId('cat21-agent-policy-not-read').textContent).toBe(NOT_READ)
    );
    expect(screen.queryByTestId('cat21-agent-policy-form')).toBeNull();
    local.read = null;
    await click('cat21-agent-policy-read-again');
    await waitFor(() => expect(field('Per-action cap (sat)').value).toBe('100000'));
  });

  it('a service worker without an answer: after 10 s the page says so', async () => {
    startWith(old);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    worker.isAnswering = false;
    openPage();
    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(screen.getByTestId('cat21-agent-policy-reading')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(2));
    expect(screen.getByTestId('cat21-agent-policy-not-read').textContent).toBe(NOT_READ);
  });
});

describe('agent mode turned off while the limits cannot be read', () => {
  function openUnread(limits: unknown = old) {
    startWith(limits);
    readFails();
    openPage();
    return screen.findByTestId('cat21-agent-policy-turn-off');
  }
  function notTurnedOff() {
    return screen.queryByTestId('cat21-agent-policy-not-turned-off')?.textContent;
  }

  it('an agent is refused meanwhile, and off is held until it can be stored', async () => {
    await openUnread();
    expect(await agentCall()).toMatchObject({ reason: 'agent-disabled' });
    await click('cat21-agent-policy-turn-off');
    await waitFor(() => expect(notTurnedOff()).toBe(OFF_FOR_NOW));
    expect(wentOnTo()).toBeNull();
    expect(session.data[AGENT_MODE_OFF_KEY]).toEqual([KEY]);
    // Storage answers again, to another service worker too.
    local.read = null;
    worker.restart();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);

    // Pressed once more: stored, beside the limits.
    await click('cat21-agent-policy-turn-off');
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(local.data[AGENT_LIMITS_KEY]).toMatchObject({ accounts: { [KEY]: old } });
    expect(local.data[agentModeOffKey(KEY)]).toBe(true);
    session.data = {};
    expect(await agentCall()).toEqual(AGENT_IS_OFF);

    // Turned on again in the form, with its limits.
    cleanup();
    await open();
    expect(field('Per-action cap (sat)').value).toBe('100000');
    expect(field('Agent mode enabled').checked).toBe(false);
    onOrOff();
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await agentCall()).toEqual(old);
  });

  it('the limits read meanwhile: the form opens with agent mode off and says so', async () => {
    await openUnread();
    await click('cat21-agent-policy-turn-off');
    await waitFor(() => expect(notTurnedOff()).toBe(OFF_FOR_NOW));
    local.read = null;
    await click('cat21-agent-policy-read-again');
    await screen.findByTestId('cat21-agent-policy-form');
    expect(field('Agent mode enabled').checked).toBe(false);
    expect(notSaved()).toBe(OFF_FOR_NOW);
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await forAnAgent()).toEqual(off);
  });

  it('a damaged entry stays until the person enters the limits anew; then an agent call runs', async () => {
    await openUnread({ enabled: true });
    local.read = null;
    await click('cat21-agent-policy-turn-off');
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(local.data[AGENT_LIMITS_KEY]).toMatchObject({ accounts: { [KEY]: { enabled: true } } });
    expect(await agentCall()).toMatchObject({ reason: 'agent-disabled' });
    cleanup();
    await open();
    expect(screen.getByTestId('cat21-agent-policy-unreadable')).toBeTruthy();
    fireEvent.click(screen.getByTestId('cat21-agent-policy-op-cat21_mint'));
    onOrOff();
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(local.data[agentModeOffKey(KEY)]).toBe(false);
    expect(await agentCall()).toMatchObject({ enabled: true, dailyCapSats: 100_000 });
  });

  it('a write that fails: off is held, and the page says for how long', async () => {
    await openUnread();
    local.read = null;
    writesFail();
    writesFail();
    await click('cat21-agent-policy-turn-off');
    // The limits are read again meanwhile: the form stands, and says it.
    await screen.findByTestId('cat21-agent-policy-form');
    await waitFor(() => expect(notSaved()).toBe(OFF_FOR_NOW));
    expect(field('Agent mode enabled').checked).toBe(false);
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it('neither held nor read back: the page says that it is not known', async () => {
    await openUnread();
    session.writes.push(write => write.fail());
    await click('cat21-agent-policy-turn-off');
    await waitFor(() => expect(notTurnedOff()).toBe(MODE_NOT_CHECKED));
  });

  it('the service worker cannot be reached: the page says that it is not known', async () => {
    await openUnread();
    const connect = vi.spyOn(chrome.runtime, 'connect').mockImplementation(() => {
      throw new Error('no service worker');
    });
    onTestFinished(() => connect.mockRestore());
    await click('cat21-agent-policy-turn-off');
    await waitFor(() => expect(notTurnedOff()).toBe(MODE_NOT_CHECKED));
  });

  it('read again, but neither held nor stored: it is off for now all the same', async () => {
    await openUnread();
    local.read = null;
    session.writes.push(write => write.fail());
    writesFail();
    writesFail();
    await click('cat21-agent-policy-turn-off');
    await waitFor(() => expect(notTurnedOff()).toBe(MAY_NOT_LAST));
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it('a person who has left the page is told on the page they are on', async () => {
    await openUnread();
    const held: (() => void)[] = [];
    session.writes.push(write => void held.push(() => write.fail()));
    await click('cat21-agent-policy-turn-off');
    await waitFor(() => expect(held).toHaveLength(1));
    cleanup();
    held[0]();
    await waitFor(() => expect(toastKeep).toHaveBeenCalledWith(stays(MODE_NOT_CHECKED)));
  });
});

it('an entry for off that is damaged counts as off for a whole agent call', async () => {
  startWith(old);
  expect(await agentCall()).toEqual(old);
  local.data[agentModeOffKey(KEY)] = { damaged: true };
  expect(await agentCall()).toEqual(AGENT_IS_OFF);
});

it('agent mode turned off beside the limits wins over a form opened before', async () => {
  startWith(old);
  const openedElsewhere = await inAPage();
  await worker.limits.turnOff(KEY);
  expect(await saveElsewhere({ ...old, dailyCapSats: 600_000 }, openedElsewhere)).toEqual({
    outcome: 'changed',
    stored: off,
  });
  // Nor do limits in the state of the store.
  limitsInTheStore(old);
  await otherChanges();
  expect(await agentCall()).toEqual(AGENT_IS_OFF);
});

describe('a save that ends after a later one was asked for', () => {
  it.each([
    ['tighter limits', () => type('Per-action cap (sat)', '5'), { maxSpendPerActionSats: 5 }],
    ['agent mode turned off', onOrOff, { enabled: false }],
  ])('the write before fails late: %s stay', async (_, change, saved) => {
    startWith(old);
    const write = holdTheNextWrite();
    await open();
    type('Per-action cap (sat)', '400000');
    await save();
    cleanup();
    await open();
    change();
    await save();
    await write.fail();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    await otherChanges();
    const latest = { ...old, ...saved };
    expect(await forAnAgent()).toEqual(latest);
    expect(await agentCall()).toEqual(latest.enabled ? latest : AGENT_IS_OFF);
  });

  it('the write before is stored late: agent mode turned off since is off', async () => {
    startWith(old);
    const write = holdTheNextWrite();
    await open();
    type('Per-action cap (sat)', '50000');
    await save();
    cleanup();
    await open();
    onOrOff();
    await save();
    await write.end();
    await waitFor(() => expect(notSaved()).toBe(CHANGED));
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(await forAnAgent()).toEqual({ ...off, maxSpendPerActionSats: 50_000 });
  });

  it.each([
    ['answers late', true, 'tighter limits', { maxSpendPerActionSats: 5 }],
    ['answers late', true, 'agent mode turned off', { enabled: false }],
    ['fails late', false, 'tighter limits', { maxSpendPerActionSats: 5 }],
    ['fails late', false, 'agent mode turned off', { enabled: false }],
  ])('"Try again" whose read %s (%s), then %s: these stay', async (_, isRead, _what, saved) => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: true });
    await open();
    type('Per-action cap (sat)', '50000');
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    let end: (() => void) | undefined;
    local.read = items => {
      local.read = null;
      return new Promise((resolve, reject) => {
        end = () => (isRead ? resolve(items) : reject(new Error('no answer')));
      });
    };
    await save();
    await waitFor(() => expect(end).toBeDefined());
    cleanup();
    await open();
    expect(field('Per-action cap (sat)').value).toBe('50000');
    if ('enabled' in saved) onOrOff();
    else type('Per-action cap (sat)', '5');
    await save();
    end?.();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    await otherChanges();
    const latest = { ...old, maxSpendPerActionSats: 50_000, ...saved };
    expect(await forAnAgent()).toEqual(latest);
    expect(await agentCall()).toEqual(latest.enabled ? latest : AGENT_IS_OFF);
  });

  it('"Try again" that ends without storage changes nothing', async () => {
    startWith(old);
    readFailsAfterTheWrite({ isStored: false });
    await open();
    type('Per-action cap (sat)', '400000');
    await save();
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    let fail: (() => void) | undefined;
    local.read = () => {
      local.read = null;
      return new Promise((_, reject) => (fail = () => reject(new Error('no answer'))));
    };
    await save();
    await waitFor(() => expect(fail).toBeDefined());
    cleanup();
    await open();
    fail?.();
    await otherChanges();
    expect(field('Per-action cap (sat)').value).toBe('100000');
    expect(await agentCall()).toEqual(old);
  });

  it('a save of another account leaves this one alone', async () => {
    startWith(old);
    const write = holdTheNextWrite();
    await open();
    type('Per-action cap (sat)', '400000');
    await save();
    cleanup();
    act(() => void store.dispatch(userSwitchesAccount({ ...account, accountIndex: 1 })));
    await open();
    await save();
    await write.fail();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    await otherChanges();
    expect(await agentCall()).toEqual(old);
    expect(await worker.limits.readFor(OTHER)).toMatchObject({ maxSpendPerActionSats: 10_000 });
  });

  it.each([
    ['is signed out meanwhile', false],
    ['is signed out and restored meanwhile', true],
  ])('of an account that %s: it sets nothing', async (_, isRestored) => {
    startWith(old);
    const write = holdTheNextWrite();
    await open();
    tighter();
    await save();
    cleanup();
    store.dispatch(resetWallet());
    await clearChromeStorage(walletIdOf(local.data[ROOT]));
    if (isRestored) store.dispatch(userSwitchesAccount(account));
    await write.end();
    await waitFor(async () => expect(await forAnAgent()).toBe('none'));
    await persistorWrites();
    expect(await forAnAgent()).toBe('none');
    expect(await inAPage()).toBe('none');
    store.dispatch(userSwitchesAccount(account));
  });
});

describe('the form opened again while its limits are being saved', () => {
  it.each([
    ['fails', false],
    ['ends well', true],
  ])('the write %s: the next save goes by what is stored', async (_, isStored) => {
    startWith(old);
    const write = holdTheNextWrite();
    await open();
    type('Per-action cap (sat)', '400000');
    await save();
    cleanup();

    await open();
    expect(field('Per-action cap (sat)').value).toBe('100000');
    await (isStored ? write.end() : write.fail());
    type('Daily cap (sat)', '600000');
    await save();
    if (isStored) {
      await waitFor(() => expect(notSaved()).toBe(CHANGED));
      expect(besideOf('maxSpendPerActionSats')).toBe('Stored now: 400000');
      expect(await forAnAgent()).toEqual({ ...old, maxSpendPerActionSats: 400_000 });
    } else {
      await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
      expect(await forAnAgent()).toEqual({ ...old, dailyCapSats: 600_000 });
    }
  });

  it('it never shows the fields first', async () => {
    startWith(old);
    openPage();
    expect(screen.queryByTestId('cat21-agent-policy-form')).toBeNull();
    expect(screen.getByTestId('cat21-agent-policy-reading')).toBeTruthy();
    await screen.findByTestId('cat21-agent-policy-form');
    expect(field('Per-action cap (sat)').value).toBe('100000');
  });
});

describe('two windows', () => {
  it('limits stored elsewhere stand beside the typed ones, and the next save goes onto them', async () => {
    startWith(old);
    await open();
    tighter();
    const elsewhere: AgentPolicy = {
      ...old,
      maxSpendPerActionSats: 5,
      dailyCapSats: 7_000,
      allowedCounterparties: ['bc1qone', 'bc1qtwo'],
      allowedOperations: ['cat21_transfer'],
    };
    const { asked } = worker;
    expect(await saveElsewhere(elsewhere, old)).toEqual({ outcome: 'stored' });
    // The save, and then the page and the request on it read again. The form keeps
    // what it was opened with.
    await waitFor(() => expect(worker.asked).toBe(asked + 3));
    await act(() => inAPage());
    await save();
    await waitFor(() => expect(notSaved()).toBe(CHANGED));
    expect(await agentCall()).toEqual(elsewhere);
    expect(field('Per-action cap (sat)').value).toBe('1234');
    expect(besideOf('maxSpendPerActionSats')).toBe('Stored now: 5');
    expect(besideOf('dailyCapSats')).toBe('Stored now: 7000');
    expect(besideOf('allowedCounterpartiesRaw')).toBe('Stored now: bc1qone, bc1qtwo');
    expect(besideOf('cat21_mint')).toBe('Stored now: off');
    expect(besideOf('cat21_transfer')).toBe('Stored now: on');
    expect(besideOf('enabled')).toBeUndefined();
    expect(besideOf('maxFeeRateSatPerVbyte')).toBeUndefined();

    // The same value typed: nothing to compare any more.
    type('Daily cap (sat)', '7000');
    expect(besideOf('dailyCapSats')).toBeUndefined();
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await forAnAgent()).toEqual({
      ...old,
      maxSpendPerActionSats: 1_234,
      dailyCapSats: 7_000,
    });
  });

  it('tightened and turned off elsewhere: a form opened before brings neither back', async () => {
    startWith(old);
    await open();
    const tightOff = { ...off, maxSpendPerActionSats: 5 };
    expect(await saveElsewhere(tightOff, old)).toEqual({ outcome: 'stored' });
    type('Daily cap (sat)', '600000');
    await save();
    await waitFor(() => expect(notSaved()).toBe(CHANGED));
    expect(besideOf('enabled')).toBe('Stored now: off');
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(await forAnAgent()).toEqual(tightOff);
  });

  it('turned off here after a change elsewhere: off is stored, with the limits of the other window', async () => {
    startWith(old);
    await open();
    const elsewhere = { ...old, maxSpendPerActionSats: 5 };
    await saveElsewhere(elsewhere, old);
    onOrOff();
    await save();
    await waitFor(() => expect(notSaved()).toBe(CHANGED));
    expect(await forAnAgent()).toEqual({ ...elsewhere, enabled: false });
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(besideOf('maxSpendPerActionSats')).toBe('Stored now: 5');
  });

  it('the other window learns of what is saved here', async () => {
    startWith(old);
    const openedElsewhere = await inAPage();
    await open();
    tighter();
    onOrOff();
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    const stored = { ...off, maxSpendPerActionSats: 1_234 };
    expect(await saveElsewhere({ ...old, dailyCapSats: 600_000 }, openedElsewhere)).toEqual({
      outcome: 'changed',
      stored,
    });
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it('limits in the state of the store count for nothing', async () => {
    startWith(off);
    limitsInTheStore(old);
    await otherChanges();
    expect(local.data[ROOT]).toMatchObject({ agentPolicy: { policies: { [KEY]: old } } });
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(await inAPage()).toEqual(off);
  });
});

describe('the limits move into their own place', () => {
  const NOTICE =
    'Agent mode is off. An earlier version could lose changes to your spending limits. Please check them, then turn agent mode on again.';
  async function beforeTheMove() {
    limitsInTheStore(old);
    await otherChanges();
    delete local.data[AGENT_LIMITS_KEY];
    delete local.data[AGENT_LIMITS_MOVED_KEY];
  }

  it('agent mode was on: an agent call is refused, and the page asks to check the limits', async () => {
    await beforeTheMove();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    await open();
    expect(screen.getByTestId('cat21-check-limits').textContent).toContain(NOTICE);
    expect(field('Per-action cap (sat)').value).toBe('100000');
    expect(field('Agent mode enabled').checked).toBe(false);

    // On again once the person has saved the limits.
    onOrOff();
    await save();
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await agentCall()).toEqual(old);
    cleanup();
    await open();
    expect(screen.queryByTestId('cat21-check-limits')).toBeNull();
  });

  it('closed by the person it stays away, and agent mode stays off', async () => {
    await beforeTheMove();
    await open();
    await click('cat21-check-limits-close');
    await waitFor(() => expect(screen.queryByTestId('cat21-check-limits')).toBeNull());
    worker.restart();
    cleanup();
    await open();
    expect(screen.queryByTestId('cat21-check-limits')).toBeNull();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });
});

it('limits are the same in whatever order their parts stand', async () => {
  startWith(undefined);
  const twoActions: AgentPolicy = {
    ...old,
    allowedOperations: ['cat21_place_bid', 'cat21_mint'],
  };
  expect(await saveElsewhere(twoActions, 'none')).toEqual({ outcome: 'stored' });
});
