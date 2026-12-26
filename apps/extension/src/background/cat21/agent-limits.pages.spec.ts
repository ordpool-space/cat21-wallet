// @vitest-environment jsdom
/* Each page of the wallet has a store of its own and writes the whole wallet state. The
   limits beside it: two real stores on one storage, and the service worker's own part. */
import { lockManager } from '@tests/unit/browser-storage';
import { createLimitsWorker } from '@tests/unit/limits-worker';
import { storedRoot } from '@tests/unit/stored-root';
import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { askToSaveLimits, askToTurnAgentModeOff } from '@shared/cat21-limits-messages';
import { type AccountLimits, isAgentModeOn } from '@shared/cat21/agent-limits';
import { AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY } from '@shared/storage/agent-limits-keys';

import captured from './fixtures/persist-root.captured.json';

const ROOT = 'persist:root';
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
const OFF = { ...LIMITS, enabled: false };
const TIGHTER = { ...LIMITS, maxSpendPerActionSats: 1_234, dailyCapSats: 2_468 };

let worker: ReturnType<typeof createLimitsWorker>;
const opened: { pause(): void }[] = [];

beforeEach(() => {
  worker = createLimitsWorker();
  const { _capture, ...root } = structuredClone(captured);
  worker.local.data = {
    [ROOT]: {
      ...root,
      softwareKeys: storedRoot({ fingerprint: 'e87a850b' }).softwareKeys,
      agentPolicy: { policies: { [ACCOUNT]: LIMITS }, spentToday: {} },
    },
  };
  vi.stubGlobal('chrome', {
    storage: worker.storage,
    runtime: { sendMessage: () => Promise.resolve(), connect: worker.connect },
  });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: lockManager() });
});
afterEach(() => {
  opened.splice(0).forEach(page => page.pause());
  vi.unstubAllGlobals();
});

/** A page of the wallet, with the wallet state as it is stored now. */
async function openPage() {
  vi.resetModules();
  const { store, persistor } = await import('@app/store');
  const { settingsSlice } = await import('@app/store/settings/settings.slice');
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  opened.push(persistor);
  expect(store.getState().agentPolicy.policies).toEqual({ [ACCOUNT]: LIMITS });
  return {
    /** Changes another setting, which stores the page's whole state. */
    async changeSetting() {
      store.dispatch(settingsSlice.actions.togglePrivateMode());
      await persistor.flush();
      expect(worker.local.data[ROOT]).toMatchObject({
        settings: { isPrivateMode: store.getState().settings.isPrivateMode },
        agentPolicy: { policies: { [ACCOUNT]: LIMITS } },
      });
    },
  };
}

async function lock() {
  const { clearWalletSession } = await import('@app/store/session-restore');
  await clearWalletSession();
}

/** What counts in this service worker, and in one that starts now. */
async function limitsNow(): Promise<AccountLimits[]> {
  const here = await worker.limits.readFor(ACCOUNT);
  worker.restart();
  return [here, await worker.limits.readFor(ACCOUNT)];
}

function save(limits: AgentPolicy, openedWith: AccountLimits) {
  return askToSaveLimits(worker.connect, { accountId: ACCOUNT, limits, openedWith });
}

describe(
  'the limits, beside a page that stores the whole wallet state',
  { timeout: 30_000 },
  () => {
    it('moved, with the page open since before: agent mode stays off', async () => {
      const page = await openPage();
      expect(await worker.limits.readFor(ACCOUNT)).toEqual(OFF);
      await page.changeSetting();
      expect(await limitsNow()).toEqual([OFF, OFF]);
      await page.changeSetting();
      expect(await limitsNow()).toEqual([OFF, OFF]);
    });

    it('moved while the page stores: agent mode is off', async () => {
      const page = await openPage();
      await Promise.all([worker.limits.readFor(ACCOUNT), page.changeSetting()]);
      expect(await limitsNow()).toEqual([OFF, OFF]);
    });

    it('agent mode off and a daily limit of 1,000 stay, whatever another page stores then', async () => {
      const first = await openPage();
      await worker.limits.readFor(ACCOUNT);
      expect(await save(LIMITS, OFF)).toEqual({ outcome: 'stored' });
      const second = await openPage();
      const low = { ...OFF, dailyCapSats: 1_000 };
      expect(await save(low, LIMITS)).toEqual({ outcome: 'stored' });
      await second.changeSetting();
      await first.changeSetting();
      expect(await limitsNow()).toEqual([low, low]);
    });

    it.each<[string, () => unknown]>([
      ['the service worker starts anew', () => worker.restart()],
      ['the wallet is locked', () => lock()],
      [
        'both',
        async () => {
          await lock();
          worker.restart();
        },
      ],
    ])('moved, then %s, then the page stores: what was saved since stays', async (_, between) => {
      const page = await openPage();
      await worker.limits.readFor(ACCOUNT);
      await between();
      await page.changeSetting();
      expect(await limitsNow()).toEqual([OFF, OFF]);
      expect(await save(TIGHTER, OFF)).toEqual({ outcome: 'stored' });
      await between();
      await page.changeSetting();
      expect(await limitsNow()).toEqual([TIGHTER, TIGHTER]);
    });

    it('a page stores between the click on off and its storing: off from the click on', async () => {
      const page = await openPage();
      await worker.limits.readFor(ACCOUNT);
      expect(await save(LIMITS, OFF)).toEqual({ outcome: 'stored' });
      const held: (() => void)[] = [];
      worker.local.writes.push(write => {
        held.push(() => {
          write.store();
          write.done();
        });
      });
      const answer = askToTurnAgentModeOff(worker.connect, ACCOUNT);
      await vi.waitFor(() => expect(held).toHaveLength(1));
      await page.changeSetting();
      expect(await worker.limits.readFor(ACCOUNT)).toEqual(OFF);
      held[0]();
      expect(await answer).toEqual({ outcome: 'stored' });
      await page.changeSetting();
      expect(await limitsNow()).toEqual([OFF, OFF]);
    });

    it.each([
      ['is gone', undefined],
      ['cannot be read', 'damaged'],
      ['has a damaged account', { accounts: { [ACCOUNT]: { enabled: true } }, toCheck: [] }],
    ])(
      'the entry of the limits %s: the wallet state does not count in its place',
      async (_, entry) => {
        const page = await openPage();
        await worker.limits.readFor(ACCOUNT);
        expect(await save(LIMITS, OFF)).toEqual({ outcome: 'stored' });
        if (entry === undefined) delete worker.local.data[AGENT_LIMITS_KEY];
        else {
          const of = worker.local.data[AGENT_LIMITS_MOVED_KEY];
          worker.local.data[AGENT_LIMITS_KEY] =
            typeof entry === 'string' ? entry : { ...entry, of };
        }
        await page.changeSetting();
        const now = await limitsNow();
        expect(now).toEqual(['unreadable', 'unreadable']);
        expect(now.map(isAgentModeOn)).toEqual([false, false]);
      }
    );

    it('the entry gives no answer: nothing is read from the wallet state in its place', async () => {
      const page = await openPage();
      await worker.limits.readFor(ACCOUNT);
      expect(await save(LIMITS, OFF)).toEqual({ outcome: 'stored' });
      await page.changeSetting();
      worker.local.read = items =>
        ROOT in items ? Promise.resolve(items) : Promise.reject(new Error('no answer'));
      await expect(worker.limits.readFor(ACCOUNT)).rejects.toThrow('no answer');
      worker.restart();
      await expect(worker.limits.readFor(ACCOUNT)).rejects.toThrow('no answer');
    });

    describe.each([
      ['before the move', false],
      ['after the move', true],
    ])('the page is open since %s', (_, isMoved) => {
      async function openPageThen() {
        if (isMoved) await worker.limits.readFor(ACCOUNT);
        const page = await openPage();
        expect(await worker.limits.readFor(ACCOUNT)).toEqual(OFF);
        return page;
      }

      it('tighter limits saved since stay', async () => {
        const page = await openPageThen();
        expect(await save(TIGHTER, OFF)).toEqual({ outcome: 'stored' });
        await page.changeSetting();
        expect(await limitsNow()).toEqual([TIGHTER, TIGHTER]);
      });

      it.each([
        ['in the form', () => save({ ...TIGHTER, enabled: false }, TIGHTER)],
        ['by the button', () => askToTurnAgentModeOff(worker.connect, ACCOUNT)],
      ])('agent mode turned off since, %s, stays off', async (__, turnOff) => {
        const page = await openPageThen();
        expect(await save(TIGHTER, OFF)).toEqual({ outcome: 'stored' });
        expect(await turnOff()).toEqual({ outcome: 'stored' });
        await page.changeSetting();
        const off = { ...TIGHTER, enabled: false };
        expect(await limitsNow()).toEqual([off, off]);
      });
    });
  }
);
