/**
 * @test-kind integration
 * Real:   goes-with-wallet.ts (`clearChromeStorage`), agent-limits.ts, spend-ledger.ts
 * Faked:  the browser's storage, whose writes can be held up
 * Proves: the limits of a wallet that was removed do not count for the same wallet restored
 */
import { lockManager } from '@tests/unit/browser-storage';
import { storedRoot } from '@tests/unit/stored-root';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY } from '@shared/storage/agent-limits-keys';
import { clearChromeStorage } from '@shared/storage/goes-with-wallet';
import { walletIdOf } from '@shared/storage/wallet-of-window';

import { createAgentLimits } from './agent-limits';
import { createOneAtATime } from './one-at-a-time';
import { createSpendLedger } from './spend-ledger';

const ROOT = 'persist:root';
const root = storedRoot();
const ACCOUNT = 'e87a850b:0';
const LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
const NEXT = { ...LIMITS, maxSpendPerActionSats: 77_777 };
type Items = Record<string, unknown>;

/** A storage area that keeps what it is given, as a copy. */
function area() {
  const store = new Map<string, unknown>();
  return {
    store,
    get(keys: string | string[] | null) {
      const names = keys === null ? [...store.keys()] : [keys].flat();
      const found = names.filter(name => store.has(name)).map(name => [name, store.get(name)]);
      return Promise.resolve<Items>(structuredClone(Object.fromEntries(found)));
    },
    set(items: Items) {
      for (const [name, value] of Object.entries(structuredClone(items))) store.set(name, value);
      return Promise.resolve();
    },
    remove(keys: string | string[]) {
      for (const name of [keys].flat()) store.delete(name);
      return Promise.resolve();
    },
  };
}
let local: ReturnType<typeof area>;
let session: ReturnType<typeof area>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  local = area();
  session = area();
  vi.stubGlobal('chrome', { ...chrome, storage: { local, session } });
  vi.stubGlobal('navigator', { locks: lockManager() });
  await restoreWallet();
  await local.set({
    [AGENT_LIMITS_KEY]: { accounts: { [ACCOUNT]: LIMITS }, toCheck: [], of: 'first' },
    [AGENT_LIMITS_MOVED_KEY]: 'first',
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The state of the same Secret Key. */
function restoreWallet() {
  return local.set({ [ROOT]: root });
}

/** A service worker whose writes of the limits can be held up, and which can end. */
function worker() {
  let isEnded = false;
  let isHeldUp = false;
  const heldUp: (() => Promise<void>)[] = [];
  function unlessEnded<T>(answer: Promise<T>): Promise<T> {
    return answer.then(value => (isEnded ? new Promise<never>(() => undefined) : value));
  }
  const oneAtATime = createOneAtATime();
  const limits = createAgentLimits({
    local: {
      get: keys => unlessEnded(local.get(keys)),
      set(items) {
        if (isEnded) return new Promise(() => undefined);
        if (!isHeldUp || !(AGENT_LIMITS_KEY in items)) return local.set(items);
        const landed = Promise.withResolvers<void>();
        heldUp.push(async () => {
          await local.set(items);
          landed.resolve();
        });
        return unlessEnded(landed.promise);
      },
    },
    session,
    oneAtATime,
    accountsWithSpend: () => Promise.resolve([]),
  });
  const ledger = createSpendLedger({
    local,
    now: () => new Date('2026-12-25T12:00:00Z'),
    oneAtATime,
  });
  return {
    limits,
    heldUp,
    bookForAgent: () =>
      ledger.bookIfAllowed(ACCOUNT, 1, async () => {
        const now = await limits.readFor(ACCOUNT);
        return typeof now === 'object' && now.enabled;
      }),
    holdUpWrites() {
      isHeldUp = true;
    },
    end() {
      isEnded = true;
    },
    async land() {
      isHeldUp = false;
      for (const land of heldUp.splice(0)) await land();
      await vi.advanceTimersByTimeAsync(20_000);
    },
  };
}

/** A save whose write has not landed within the time a write has. */
async function saveThatIsGivenUp() {
  const first = worker();
  expect(await first.limits.readFor(ACCOUNT)).toEqual(LIMITS);
  first.holdUpWrites();
  const saved = first.limits.save(ACCOUNT, NEXT, LIMITS);
  await vi.advanceTimersByTimeAsync(20_000);
  expect((await saved).outcome).not.toBe('stored');
  expect(first.heldUp).toHaveLength(1);
  return first;
}

/** What the next service worker reads, which signs nothing for an agent. */
async function readWithoutAgent() {
  const next = worker();
  const limits = await next.limits.readFor(ACCOUNT);
  await expect(next.bookForAgent()).rejects.toMatchObject({ reason: 'over-limit' });
  return limits;
}

describe('the same wallet restored does not get the limits', () => {
  it('of a late write, for the service worker that made it', async () => {
    const first = await saveThatIsGivenUp();
    await clearChromeStorage(walletIdOf(root));
    await first.land();
    await restoreWallet();
    expect(await first.limits.readFor(ACCOUNT)).toBe('none');
    expect(await readWithoutAgent()).toBe('none');
  });

  it('of a late write, for the next service worker', async () => {
    const first = await saveThatIsGivenUp();
    await clearChromeStorage(walletIdOf(root));
    first.end();
    await first.land();
    await restoreWallet();
    // Not "none": the person is asked to look at them.
    expect(await readWithoutAgent()).toBe('unreadable');
  });

  it('of a save that was under way at the removal, for the next service worker', async () => {
    const first = worker();
    await first.limits.readFor(ACCOUNT);
    first.holdUpWrites();
    void first.limits.save(ACCOUNT, NEXT, LIMITS);
    await vi.advanceTimersByTimeAsync(0);
    expect(first.heldUp).toHaveLength(1);
    await clearChromeStorage(walletIdOf(root));
    first.end();
    await first.land();
    await restoreWallet();
    // Not "none": the person is asked to look at them.
    expect(await readWithoutAgent()).toBe('unreadable');
  });

  it('of a write that landed before the removal', async () => {
    const first = await saveThatIsGivenUp();
    first.end();
    await first.land();
    // Without a removal they count.
    const next = worker();
    expect(await next.limits.readFor(ACCOUNT)).toEqual(NEXT);
    expect(await next.bookForAgent()).toEqual(expect.any(Number));
    await clearChromeStorage(walletIdOf(root));
    await restoreWallet();
    expect(await readWithoutAgent()).toBe('none');
  });
});
