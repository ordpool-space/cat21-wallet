// @vitest-environment jsdom
/* The limits page closes once its limits are stored, over the real store and
   redux-persist. Mocked: chrome.storage.local, the names of the accounts. */
import { Provider } from 'react-redux';

import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { field, renderCatForm, type, wentOnTo } from '@tests/unit/cat-form-page';

import '@tests/unit/jsdom-bytes';

import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetWallet } from '@leather.io/state';

import { createKeptBids } from '@shared/cat21/kept-bids';

import { persistor, store } from '@app/store';
import { userSwitchesAccount } from '@app/store/active/active.slice';
import { useReadLimitsFirst } from '@app/store/agent-policy/agent-policy.hooks';
import { selectAgentPolicyForAccount } from '@app/store/agent-policy/agent-policy.selectors';
import {
  clearPolicyForAccount,
  setPolicyForAccount,
} from '@app/store/agent-policy/agent-policy.slice';
import {
  beginTurn,
  checkWrittenLimits,
  confirmLimits,
} from '@app/store/agent-policy/confirm-limits';
import {
  agentModeTurnedOn,
  limitsNotStored,
  limitsStored,
} from '@app/store/agent-policy/limits-not-stored.slice';
import { makeAgentPolicyDeps } from '@background/cat21/agent-policy-deps';
import {
  type AgentCallWires,
  runAutonomousCat21Call,
} from '@background/cat21/background-agent-call';
import { decodeAgentPolicy } from '@background/cat21/decode-agent-policy';

import { Cat21AgentPolicyWizard } from './cat21-agent-policy-wizard';

const ROOT = 'persist:root';

/** `chrome.storage.local`: gives copies back, keys in order of the alphabet, as Chrome does. */
const disk = vi.hoisted(() => {
  function sorted(value: unknown): unknown {
    return JSON.parse(
      JSON.stringify(value, (_, part: unknown) =>
        typeof part === 'object' && part !== null && !Array.isArray(part)
          ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b)))
          : part
      )
    );
  }
  type Write = (done: () => void, store: () => void) => void;
  const state = {
    root: undefined as unknown,
    /** What the next writes of the root meet instead of being stored at once. */
    writes: [] as Write[],
    /** What the page's next read answers instead of the stored root. */
    read: null as null | (() => Promise<unknown>),
    lastError: undefined as undefined | { message: string },
    /** Ends the writes nobody answered: until then the next one waits for its turn. */
    giveUp: [] as (() => void)[],
  };
  const local = {
    get(key: unknown) {
      const items = state.root === undefined ? {} : { 'persist:root': sorted(state.root) };
      // The look before a write names the id of the wallet too, `getRootState` the state alone:
      // the page waits for that.
      if (!Array.isArray(key) || key.length > 1) return Promise.resolve(items);
      return state.read ? state.read() : Promise.resolve(items);
    },
    set(items: Record<string, unknown>) {
      const root = sorted(items['persist:root']);
      function store() {
        if (items['persist:root'] !== undefined) state.root = root;
      }
      const write = state.writes.shift();
      if (write) {
        return new Promise<void>((resolve, reject) => {
          state.giveUp.push(() => reject(new Error('no answer')));
          function answer() {
            if (state.lastError) reject(new Error(state.lastError.message));
            else resolve();
          }
          write(answer, store);
        });
      }
      store();
      return Promise.resolve();
    },
    remove: () => Promise.resolve(),
  };
  Object.assign(globalThis, {
    chrome: {
      storage: {
        onChanged: { addListener: () => undefined },
        local,
        session: { get: () => Promise.resolve({}) },
      },
      runtime: { sendMessage: () => Promise.resolve() },
    },
  });
  return state;
});
vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useCurrentAccountDisplayName: () => ({ data: 'Account 1' }),
}));

const account = { fingerprint: 'a1b2c3d4', accountIndex: 0 };
const KEY = 'a1b2c3d4:0';
const old: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
const OLD_APPLY = 'Your limits could not be saved, so your old limits still apply. Try again.';
const STAYS_OFF = 'Your limits could not be saved, so agent mode stays off. Try again.';
const STILL_ON = 'Agent mode could not be turned off. Try again.';
const LIMITS_NOT_CHECKED = 'The wallet could not check whether your limits were saved. Try again.';
const MODE_NOT_CHECKED = 'The wallet could not check whether agent mode is off. Try again.';

/** The limits an agent call would meet now. */
function forAnAgent() {
  return decodeAgentPolicy(disk.root, KEY);
}
/** What a whole agent call is checked against now, or what it is refused with. */
async function agentCall(): Promise<unknown> {
  let limits: AgentPolicy | null = null;
  function notReached(): never {
    throw new Error('not reached');
  }
  const wires: AgentCallWires = {
    isUnlocked: () => Promise.resolve(true),
    readUnlockId: () => Promise.resolve('unlock'),
    readWalletId: () => Promise.resolve('wallet'),
    readRoot: () => Promise.resolve(disk.root),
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

/** The limits this page goes by. */
function inThePage() {
  return selectAgentPolicyForAccount(store.getState(), KEY);
}
/** What this page says to a mint the person makes. */
function manualMint() {
  const { evaluateAgentPolicy } = makeAgentPolicyDeps({
    getState: () => store.getState(),
    accountId: KEY,
    spentToday: () => 0,
    getOwnAddresses: () => ['bc1qown'],
  });
  return evaluateAgentPolicy({ recipient: 'bc1qown', feeRate: 2 });
}
/** Whatever this page still writes. */
async function lastWrites() {
  await act(() => persistor.flush());
  await persistorWrites();
}
/** Further changes in this page. */
async function otherChanges() {
  act(() => void store.dispatch(userSwitchesAccount({ ...account, accountIndex: 1 })));
  await lastWrites();
  act(() => void store.dispatch(userSwitchesAccount(account)));
  await lastWrites();
}
/** An answer of the storage: a state without the sites counts as one that cannot be read. */
function readBack(agentPolicy: object) {
  return { [ROOT]: { appPermissions: { ids: [], entities: {} }, agentPolicy } };
}
/** Limits stored meanwhile. */
function storeMeanwhile(limits: unknown) {
  disk.root = {
    ...(typeof disk.root === 'object' ? disk.root : {}),
    agentPolicy: { policies: { [KEY]: limits }, spentToday: {} },
  };
}
function click(testId: string) {
  return act(async () => {
    fireEvent.click(screen.getByTestId(testId));
    await Promise.resolve();
  });
}
function open() {
  renderCatForm(
    <Provider store={store}>
      <Cat21AgentPolicyWizard />
    </Provider>
  );
}
async function startWith(policy: AgentPolicy | undefined) {
  store.dispatch(limitsStored({ accountId: KEY }));
  store.dispatch(agentModeTurnedOn({ accountId: KEY }));
  store.dispatch(
    policy
      ? setPolicyForAccount({ accountId: KEY, policy: { ...policy } })
      : clearPolicyForAccount({ accountId: KEY })
  );
  await persistor.flush();
  expect(forAnAgent()).toEqual(policy ?? null);
}
function notSaved() {
  return screen.queryByTestId('cat21-agent-policy-not-saved')?.textContent;
}
/** The next write of the root waits for `end`. */
function holdTheNextWrite() {
  const held: (() => void)[] = [];
  disk.writes.push((done, toDisk) => void held.push(toDisk, done));
  return {
    end() {
      expect(held).toHaveLength(2);
      held.forEach(step => step());
    },
  };
}
function fails(done: () => void) {
  disk.lastError = { message: 'full' };
  done();
  disk.lastError = undefined;
}

beforeAll(async () => {
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  store.dispatch(userSwitchesAccount(account));
});
beforeEach(() => {
  disk.writes = [];
  disk.read = null;
});
afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  disk.giveUp.splice(0).forEach(end => end());
  await persistor.flush();
});

describe('the limits form closes once the limits are stored', () => {
  it.each([
    [
      'tighter limits',
      () => type('Per-action cap (sat)', '1234'),
      { maxSpendPerActionSats: 1_234 },
    ],
    ['agent mode off', () => fireEvent.click(field('Agent mode enabled')), { enabled: false }],
  ])('%s: it is open until then, and once it is closed they are there', async (_, edit, wanted) => {
    await startWith(old);
    const write = holdTheNextWrite();
    open();
    edit();
    await click('cat21-agent-policy-save');
    await persistorWrites();
    expect(forAnAgent()).toEqual(old);
    expect(wentOnTo()).toBeNull();
    expect(screen.getByTestId<HTMLButtonElement>('cat21-agent-policy-save').disabled).toBe(true);

    // What is stored at the moment the form closes.
    let storedAtClose: AgentPolicy | null = null;
    write.end();
    await waitFor(() => {
      expect(wentOnTo()?.pathname).toBe('/before');
      storedAtClose ??= forAnAgent();
    });
    expect(storedAtClose).toEqual({ ...old, ...wanted });
    expect(notSaved()).toBeUndefined();
  });

  it('the first limits of an account are there once it is closed', async () => {
    await startWith(undefined);
    open();
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(forAnAgent()).toMatchObject({ enabled: true, maxSpendPerActionSats: 10_000 });
  });
});

describe('limits that are not stored', () => {
  function tighter() {
    type('Per-action cap (sat)', '1234');
  }
  function onOrOff() {
    fireEvent.click(field('Agent mode enabled'));
  }

  it.each([
    ['old limits', old, tighter, OLD_APPLY],
    ['old limits with agent mode off', { ...old, enabled: false }, tighter, STAYS_OFF],
    ['agent mode off, turned on', { ...old, enabled: false }, onOrOff, STAYS_OFF],
    ['no limits', undefined, tighter, STAYS_OFF],
    ['no limits, agent mode unticked', undefined, onOrOff, STAYS_OFF],
    ['agent mode on, turned off', old, onOrOff, STILL_ON],
  ])(
    'a write that fails, %s: the form stays and says what applies',
    async (_, before, edit, text) => {
      await startWith(before);
      disk.writes.push(done => fails(done));
      open();
      edit();
      const typed = field('Per-action cap (sat)').value;
      const ticked = field('Agent mode enabled').checked;
      await click('cat21-agent-policy-save');
      await waitFor(() => expect(notSaved()).toBe(text));
      expect(wentOnTo()).toBeNull();
      expect(field('Per-action cap (sat)').value).toBe(typed);
      expect(field('Agent mode enabled').checked).toBe(ticked);
      // The page and an agent go on with the same limits.
      expect(inThePage() ?? null).toEqual(before ?? null);
      expect(forAnAgent()).toEqual(before ?? null);
      expect(await agentCall()).toEqual(before?.enabled ? before : AGENT_IS_OFF);

      // The same form once more, with a storage that works.
      await lastWrites();
      const write = holdTheNextWrite();
      await click('cat21-agent-policy-save');
      await act(() => persistorWrites());
      expect(notSaved()).toBeUndefined();
      write.end();
      await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
      expect(forAnAgent()).toMatchObject({ maxSpendPerActionSats: Number(typed), enabled: ticked });
    }
  );

  it('a write without an answer: the form says so after 5 s and can be sent again', async () => {
    await startWith(old);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    disk.writes.push(() => undefined);
    open();
    tighter();
    await click('cat21-agent-policy-save');
    await act(() => vi.advanceTimersByTimeAsync(4_999));
    expect(notSaved()).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(notSaved()).toBe(OLD_APPLY);
    expect(wentOnTo()).toBeNull();
    expect(inThePage()).toEqual(old);
    expect(screen.getByTestId<HTMLButtonElement>('cat21-agent-policy-save').disabled).toBe(false);
  });

  it('a write that ends late: nothing is written after it', async () => {
    await startWith(old);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const write: (() => void)[] = [];
    disk.writes.push((done, toDisk) => void write.push(toDisk, done));
    open();
    onOrOff();
    await click('cat21-agent-policy-save');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(notSaved()).toBe(STILL_ON);
    expect(await agentCall()).toEqual(old);
    write.forEach(step => step());
    vi.useRealTimers();
    await lastWrites();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);

    // Opened again, the form says what is stored now.
    cleanup();
    open();
    await waitFor(() => expect(field('Agent mode enabled').checked).toBe(false));
  });

  it('other limits read back: the form says so and the page goes by them', async () => {
    await startWith(old);
    const storedNow = { ...old, maxSpendPerActionSats: 5 };
    disk.read = () => {
      storeMeanwhile(storedNow);
      return Promise.resolve({ [ROOT]: disk.root });
    };
    open();
    tighter();
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(OLD_APPLY));
    expect(wentOnTo()).toBeNull();
    expect(inThePage()).toEqual(storedNow);
    expect(manualMint()).toMatchObject({ allowed: false });
    await lastWrites();
    expect(await agentCall()).toEqual(storedNow);
  });

  it('an entry an agent call cannot read stays off, and the page signs nothing by hand', async () => {
    await startWith(old);
    storeMeanwhile({ enabled: true });
    disk.writes.push(done => fails(done));
    open();
    tighter();
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(STAYS_OFF));
    expect(wentOnTo()).toBeNull();
    expect(screen.queryByTestId('cat21-agent-policy-unreadable')).toBeNull();
    expect(manualMint()).toEqual({ allowed: false, reason: 'policy-unreadable' });
    await lastWrites();
    expect(await agentCall()).toMatchObject({ reason: 'agent-disabled' });
  });

  it.each([
    ['agent mode turned on', { ...old, enabled: false }, onOrOff, STAYS_OFF],
    ['looser limits', old, () => type('Per-action cap (sat)', '400000'), OLD_APPLY],
    ['tighter limits', old, tighter, OLD_APPLY],
    ['the first limits', undefined, tighter, STAYS_OFF],
  ])('%s, not saved: further changes in the page leave it so', async (_, before, edit, text) => {
    await startWith(before);
    disk.writes.push(done => fails(done));
    open();
    edit();
    const typed = field('Per-action cap (sat)').value;
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(text));
    expect(field('Per-action cap (sat)').value).toBe(typed);
    await otherChanges();
    expect(forAnAgent()).toEqual(before ?? null);
    expect(await agentCall()).toEqual(before?.enabled ? before : AGENT_IS_OFF);
    expect(inThePage()).toEqual(before);
  });

  it('it takes over the limits of this one account and nothing else that was read', async () => {
    const other = 'a1b2c3d4:1';
    const storedNow = { ...old, maxSpendPerActionSats: 5 };
    store.dispatch(setPolicyForAccount({ accountId: other, policy: old }));
    await startWith(old);
    const { agentPolicy, settings } = store.getState();
    open();
    tighter();
    disk.writes.push(done => fails(done));
    disk.read = () =>
      Promise.resolve({
        [ROOT]: {
          appPermissions: { ids: [], entities: {} },
          settings: { ...settings, isPrivateMode: !settings.isPrivateMode },
          agentPolicy: {
            policies: { [KEY]: storedNow, [other]: storedNow },
            spentToday: { [KEY]: { sats: 7, dayKey: '2026-12-24' } },
          },
        },
      });
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(OLD_APPLY));
    expect(store.getState().agentPolicy).toEqual({
      ...agentPolicy,
      policies: { ...agentPolicy.policies, [KEY]: storedNow },
    });
    expect(store.getState().settings).toEqual(settings);
    store.dispatch(clearPolicyForAccount({ accountId: other }));
  });

  it('an entry that cannot be read is kept as it is', async () => {
    await startWith(old);
    storeMeanwhile({ enabled: true });
    disk.writes.push(done => fails(done));
    open();
    tighter();
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(STAYS_OFF));
    await otherChanges();
    expect(disk.root).toMatchObject({ agentPolicy: { policies: { [KEY]: { enabled: true } } } });
    expect(forAnAgent()).toBeNull();
    expect(manualMint()).toEqual({ allowed: false, reason: 'policy-unreadable' });
  });

  it.each([
    ['fails', () => Promise.resolve({ [ROOT]: disk.root }), STILL_ON],
    ['has no answer', () => Promise.reject(new Error('no answer')), LIMITS_NOT_CHECKED],
  ])(
    'turned off once, it stays off when looser limits are not saved: %s',
    async (_, read, text) => {
      await startWith(old);
      open();
      disk.writes.push(done => fails(done));
      onOrOff();
      await click('cat21-agent-policy-save');
      await waitFor(() => expect(notSaved()).toBe(STILL_ON));

      onOrOff();
      type('Per-action cap (sat)', '400000');
      disk.writes.push(done => fails(done));
      disk.read = read;
      await click('cat21-agent-policy-save');
      await waitFor(() => expect(notSaved()).toBe(text));
      expect(field('Per-action cap (sat)').value).toBe('400000');
      await otherChanges();
      expect(await agentCall()).toEqual(AGENT_IS_OFF);
      expect(forAnAgent()).toEqual({ ...old, enabled: false });

      // Turned on again and stored: from here on the page goes by what is stored.
      cleanup();
      disk.read = null;
      open();
      await waitFor(() => expect(field('Agent mode enabled').checked).toBe(false));
      onOrOff();
      type('Per-action cap (sat)', '400000');
      await click('cat21-agent-policy-save');
      await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
      const on = { ...old, maxSpendPerActionSats: 400_000 };
      expect(await agentCall()).toEqual(on);
      await lastWrites();
      cleanup();
      open();
      tighter();
      disk.writes.push(done => fails(done));
      await click('cat21-agent-policy-save');
      await waitFor(() => expect(notSaved()).toBe(OLD_APPLY));
      await otherChanges();
      expect(await agentCall()).toEqual(on);
    }
  );

  it('turned off without an answer, it stays off when turning it on is not saved', async () => {
    await startWith(old);
    open();
    disk.writes.push(done => fails(done));
    disk.read = () => Promise.reject(new Error('no answer'));
    onOrOff();
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(MODE_NOT_CHECKED));

    onOrOff();
    type('Per-action cap (sat)', '400000');
    disk.writes.push(done => fails(done));
    disk.read = null;
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(STILL_ON));
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it('other limits saved with agent mode off never bring it on', async () => {
    await startWith({ ...old, enabled: false });
    open();
    disk.writes.push(done => fails(done));
    disk.read = () => Promise.resolve(readBack({ policies: { [KEY]: old } }));
    tighter();
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(STILL_ON));
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it.each([
    ['the limits it was turned off with', false],
    ['limits changed while it was off', true],
  ])('turned off and stored, then not turned on: off, with %s', async (_, isChanged) => {
    await startWith(old);
    async function saveAndClose(change: () => void) {
      open();
      change();
      await click('cat21-agent-policy-save');
      await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
      cleanup();
    }
    await saveAndClose(onOrOff);
    if (isChanged) await saveAndClose(tighter);
    const off = forAnAgent();
    expect(off).toEqual({
      ...old,
      enabled: false,
      ...(isChanged && { maxSpendPerActionSats: 1_234 }),
    });

    open();
    onOrOff();
    type('Per-action cap (sat)', '400000');
    disk.read = () => {
      storeMeanwhile(old);
      return Promise.resolve({ [ROOT]: disk.root });
    };
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(STILL_ON));
    disk.read = null;
    expect(inThePage()).toEqual(old);
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(forAnAgent()).toEqual(off);
  });

  it('a person who has gone to another account meanwhile stays on its form', async () => {
    await startWith(old);
    const write = holdTheNextWrite();
    open();
    tighter();
    await click('cat21-agent-policy-save');
    await persistorWrites();
    act(() => void store.dispatch(userSwitchesAccount({ ...account, accountIndex: 1 })));
    write.end();
    await act(() => persistorWrites());
    expect(forAnAgent()).toMatchObject({ maxSpendPerActionSats: 1_234 });
    expect(wentOnTo()).toBeNull();
    expect(screen.getByTestId('cat21-agent-policy-form')).toBeTruthy();
    act(() => void store.dispatch(userSwitchesAccount(account)));
  });
});

describe('storage does not say whether the limits are stored', () => {
  function noAnswer() {
    disk.read = () => Promise.reject(new Error('no answer'));
  }
  function turnOff() {
    fireEvent.click(field('Agent mode enabled'));
  }

  it.each([
    ['fails', () => Promise.reject(new Error('no answer'))],
    ['gives no answer', () => new Promise(() => undefined)],
  ])('agent mode turned off, the read %s: it is off and stays off', async (_, read) => {
    await startWith(old);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    disk.read = read;
    open();
    turnOff();
    await click('cat21-agent-policy-save');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(notSaved()).toBe(MODE_NOT_CHECKED);
    expect(wentOnTo()).toBeNull();
    expect(field('Agent mode enabled').checked).toBe(false);
    vi.useRealTimers();
    await lastWrites();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(manualMint()).toEqual({ allowed: false, reason: 'policy-unreadable' });

    // A second try says the same, and other changes of this page leave it off.
    disk.read = () => Promise.reject(new Error('no answer'));
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(MODE_NOT_CHECKED));
    await otherChanges();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it('agent mode turned off, the read answers too late: it is off', async () => {
    await startWith(old);
    const rootBefore = disk.root;
    const answers: ((items: unknown) => void)[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    disk.read = () => new Promise(resolve => void answers.push(resolve));
    open();
    turnOff();
    await click('cat21-agent-policy-save');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(answers).toHaveLength(1);
    answers[0]({ [ROOT]: rootBefore });
    vi.useRealTimers();
    await lastWrites();
    expect(notSaved()).toBe(MODE_NOT_CHECKED);
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it('agent mode turned off and the form left with Cancel: it stays off', async () => {
    await startWith(old);
    const write = holdTheNextWrite();
    noAnswer();
    open();
    turnOff();
    await click('cat21-agent-policy-save');
    await persistorWrites();
    fireEvent.click(screen.getByText('Cancel'));
    write.end();
    await lastWrites();
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
  });

  it('tighter limits are the ones that apply', async () => {
    await startWith(old);
    noAnswer();
    open();
    type('Per-action cap (sat)', '1234');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    await lastWrites();
    expect(await agentCall()).toEqual({ ...old, maxSpendPerActionSats: 1_234 });
  });

  it('after a read without an answer nothing more is written', async () => {
    await startWith(old);
    const storedNow = { ...old, maxSpendPerActionSats: 5 };
    open();
    storeMeanwhile(storedNow);
    noAnswer();
    disk.writes.push(done => fails(done));
    type('Per-action cap (sat)', '1234');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    await lastWrites();
    expect(await agentCall()).toEqual(storedNow);
  });

  it('an account that is signed out stays signed out', async () => {
    await startWith(old);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    disk.read = () => new Promise(() => undefined);
    open();
    turnOff();
    await click('cat21-agent-policy-save');
    cleanup();
    store.dispatch(resetWallet());
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    await lastWrites();
    expect(forAnAgent()).toBeNull();
    expect(store.getState().limitsNotStored).toEqual({});
    store.dispatch(userSwitchesAccount(account));
  });

  it('"Try again" looks first: limits that are stored are not written once more', async () => {
    await startWith(old);
    noAnswer();
    open();
    type('Per-action cap (sat)', '1234');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    expect(field('Per-action cap (sat)').value).toBe('1234');
    disk.read = null;
    const write = vi.fn();
    disk.writes.push(write);
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    await persistorWrites();
    expect(write).not.toHaveBeenCalled();
    expect(manualMint()).toEqual({ allowed: true });
  });

  it('after it, agent mode is turned off at once, without a look first', async () => {
    await startWith(old);
    noAnswer();
    open();
    type('Per-action cap (sat)', '1234');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    disk.read = () => new Promise(() => undefined);
    turnOff();
    await click('cat21-agent-policy-save');
    await act(() => persistorWrites());
    expect(await agentCall()).toEqual(AGENT_IS_OFF);
    expect(wentOnTo()).toBeNull();
  });

  it('no limits, agent mode unticked: the form speaks of the limits', async () => {
    await startWith(undefined);
    noAnswer();
    open();
    turnOff();
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
  });

  it.each([
    ['is signed out meanwhile', false],
    ['is signed out and restored meanwhile', true],
  ])('"Try again" of an account that %s sets nothing', async (_, isRestored) => {
    await startWith(old);
    disk.read = () => Promise.reject(new Error('no answer'));
    open();
    type('Per-action cap (sat)', '1234');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    let end: (() => void) | undefined;
    disk.read = () => new Promise((_, reject) => (end = () => reject(new Error('no answer'))));
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(end).toBeDefined());
    cleanup();
    store.dispatch(resetWallet());
    if (isRestored) store.dispatch(userSwitchesAccount(account));
    end?.();
    await lastWrites();
    expect(forAnAgent()).toBeNull();
    expect(store.getState().agentPolicy.policies).toEqual({});
    store.dispatch(userSwitchesAccount(account));
  });

  it('"Try again" with other values saves those', async () => {
    await startWith(old);
    noAnswer();
    open();
    type('Per-action cap (sat)', '1234');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    disk.read = null;
    type('Per-action cap (sat)', '777');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    expect(await agentCall()).toEqual({ ...old, maxSpendPerActionSats: 777 });
  });

  it('the form opened again reads storage first and shows only what is there', async () => {
    await startWith(old);
    noAnswer();
    disk.writes.push(done => fails(done));
    open();
    type('Per-action cap (sat)', '1234');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    cleanup();

    open();
    expect(screen.getByTestId('cat21-agent-policy-reading').textContent).toBe(
      'Checking your spending limits…'
    );
    await waitFor(() =>
      expect(screen.getByTestId('cat21-agent-policy-not-read').textContent).toBe(LIMITS_NOT_CHECKED)
    );
    expect(screen.queryByTestId('cat21-agent-policy-form')).toBeNull();
    disk.read = null;
    await click('cat21-agent-policy-read-again');
    await waitFor(() => expect(field('Per-action cap (sat)').value).toBe('100000'));
  });
});

describe('the form opened again while its limits are being saved', () => {
  it.each([
    ['fails', false, '100000'],
    ['ends well', true, '400000'],
  ])('the write %s: it waits for it and shows what is stored', async (_, isStored, shown) => {
    await startWith(old);
    const write: { store(): void; done(): void } = { store: vi.fn(), done: vi.fn() };
    disk.writes.push((done, toDisk) => Object.assign(write, { store: toDisk, done }));
    open();
    type('Per-action cap (sat)', '400000');
    await click('cat21-agent-policy-save');
    await act(() => persistorWrites());
    expect(screen.queryByTestId('cat21-agent-policy-unreadable')).toBeNull();
    // Until it is known what is stored, nothing is signed by hand.
    expect(manualMint()).toEqual({ allowed: false, reason: 'policy-unreadable' });
    cleanup();

    open();
    await act(() => persistorWrites());
    expect(screen.getByTestId('cat21-agent-policy-reading')).toBeTruthy();
    if (isStored) {
      write.store();
      write.done();
    } else {
      fails(() => write.done());
    }
    await waitFor(() => expect(field('Per-action cap (sat)').value).toBe(shown));
    expect(inThePage()).toEqual({ ...old, maxSpendPerActionSats: Number(shown) });
    expect(manualMint()).toEqual({ allowed: true });
  });

  it.each([
    ['tighter limits', () => type('Per-action cap (sat)', '5'), { maxSpendPerActionSats: 5 }],
    [
      'agent mode turned off',
      () => fireEvent.click(field('Agent mode enabled')),
      { enabled: false },
    ],
  ])('%s saved then stay when the read of the save before ends late', async (_, change, saved) => {
    await startWith(old);
    // The first read answers only when told, with what was there when it was asked.
    let answer: (() => void) | undefined;
    disk.read = () => {
      const then = { [ROOT]: disk.root };
      disk.read = null;
      return new Promise(resolve => void (answer = () => resolve(then)));
    };
    open();
    type('Per-action cap (sat)', '50000');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(answer).toBeDefined());
    cleanup();
    open();
    await waitFor(() => expect(field('Per-action cap (sat)').value).toBe('50000'));
    change();
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    const latest = { ...old, maxSpendPerActionSats: 50_000, ...saved };
    expect(forAnAgent()).toEqual(latest);

    await act(async () => {
      answer?.();
      await persistorWrites();
    });
    expect(inThePage()).toEqual(latest);
    await otherChanges();
    expect(forAnAgent()).toEqual(latest);
    expect(await agentCall()).toEqual(latest.enabled ? latest : AGENT_IS_OFF);
  });

  it.each([
    ['answers late', true, 'tighter limits', { maxSpendPerActionSats: 5 }],
    ['answers late', true, 'agent mode turned off', { enabled: false }],
    ['fails late', false, 'tighter limits', { maxSpendPerActionSats: 5 }],
    ['fails late', false, 'agent mode turned off', { enabled: false }],
  ])(
    '"Try again" whose read %s (%s), then %s saved: these stay',
    async (_, isRead, _what, saved) => {
      await startWith(old);
      disk.read = () => Promise.reject(new Error('no answer'));
      open();
      type('Per-action cap (sat)', '50000');
      await click('cat21-agent-policy-save');
      await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
      let end: (() => void) | undefined;
      disk.read = () => {
        const then = { [ROOT]: { agentPolicy: { policies: { [KEY]: old } } } };
        disk.read = null;
        return new Promise((resolve, reject) => {
          end = () => (isRead ? resolve(then) : reject(new Error('no answer')));
        });
      };
      await click('cat21-agent-policy-save');
      await waitFor(() => expect(end).toBeDefined());
      cleanup();
      open();
      await waitFor(() => expect(field('Per-action cap (sat)').value).toBe('50000'));
      if ('enabled' in saved) fireEvent.click(field('Agent mode enabled'));
      else type('Per-action cap (sat)', '5');
      await click('cat21-agent-policy-save');
      await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
      const latest = { ...old, maxSpendPerActionSats: 50_000, ...saved };
      expect(forAnAgent()).toEqual(latest);

      await act(async () => {
        end?.();
        await persistorWrites();
      });
      expect(inThePage()).toEqual(latest);
      await otherChanges();
      expect(forAnAgent()).toEqual(latest);
      expect(await agentCall()).toEqual(latest.enabled ? latest : AGENT_IS_OFF);
    }
  );

  it('"Try again" sets nothing once the form opened again shows what is stored', async () => {
    await startWith(old);
    disk.read = () => Promise.reject(new Error('no answer'));
    open();
    type('Per-action cap (sat)', '400000');
    disk.writes.push(done => fails(done));
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(notSaved()).toBe(LIMITS_NOT_CHECKED));
    let end: (() => void) | undefined;
    disk.read = () => {
      disk.read = null;
      return new Promise((_, reject) => (end = () => reject(new Error('no answer'))));
    };
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(end).toBeDefined());
    cleanup();
    open();
    await waitFor(() => expect(field('Per-action cap (sat)').value).toBe('100000'));
    await act(async () => {
      end?.();
      await persistorWrites();
    });
    expect(field('Per-action cap (sat)').value).toBe('100000');
    await otherChanges();
    expect(await agentCall()).toEqual(old);
  });

  it('a save of another account leaves the check of this one alone', async () => {
    await startWith(old);
    let answer: (() => void) | undefined;
    disk.read = () => {
      const then = { [ROOT]: disk.root };
      disk.read = null;
      return new Promise(resolve => (answer = () => resolve(then)));
    };
    disk.writes.push(done => fails(done));
    open();
    type('Per-action cap (sat)', '400000');
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(answer).toBeDefined());
    cleanup();
    act(() => void store.dispatch(userSwitchesAccount({ ...account, accountIndex: 1 })));
    open();
    await click('cat21-agent-policy-save');
    await waitFor(() => expect(wentOnTo()?.pathname).toBe('/before'));
    await act(async () => {
      answer?.();
      await persistorWrites();
    });
    expect(inThePage()).toEqual(old);
    await otherChanges();
    expect(await agentCall()).toEqual(old);
  });

  it('a save begun while the write before is under way is checked by itself alone', async () => {
    await startWith(old);
    const write = holdTheNextWrite();
    store.dispatch(setPolicyForAccount({ accountId: KEY, policy: { ...old, dailyCapSats: 7 } }));
    const before = checkWrittenLimits(store, KEY, beginTurn(KEY));
    await persistorWrites();
    const latest = { ...old, maxSpendPerActionSats: 5 };
    store.dispatch(setPolicyForAccount({ accountId: KEY, policy: latest }));
    beginTurn(KEY);
    disk.read = () => Promise.resolve(readBack({ policies: { [KEY]: old } }));
    write.end();
    expect(await before).toEqual({ known: old, isStored: false });
    expect(inThePage()).toEqual(latest);
  });

  it('it never shows the fields first', async () => {
    await startWith(old);
    store.dispatch(limitsNotStored({ accountId: KEY, known: 'not-read' }));
    const shown: string[] = [];
    renderHook(
      () => {
        shown.push(useReadLimitsFirst(KEY).reading);
      },
      { wrapper: ({ children }) => <Provider store={store}>{children}</Provider> }
    );
    await waitFor(() => expect(shown.at(-1)).toBe('done'));
    expect(shown[0]).toBe('reading');
  });
});

it('limits are the same in whatever order their parts stand', async () => {
  const twoActions: AgentPolicy = {
    ...old,
    allowedOperations: ['cat21_place_bid', 'cat21_mint'],
  };
  store.dispatch(setPolicyForAccount({ accountId: KEY, policy: twoActions }));
  const answer = await confirmLimits(store, KEY, {
    limits: twoActions,
    isTurningOff: false,
    turn: beginTurn(KEY),
  });
  expect(answer).toBe('stored');
});

/** redux-persist writes one part of the state per tick of its timer. */
function persistorWrites() {
  return new Promise(resolve => setTimeout(resolve, 60));
}
