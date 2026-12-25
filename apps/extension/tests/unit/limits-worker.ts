/* `chrome` as the limits pages need it: two storage areas, and a service worker that
   answers on the limits port with the real reader and writer behind it. */
import {
  AGENT_LIMITS_KEY,
  AGENT_LIMITS_MOVED_KEY,
  noAgentLimits,
} from '@shared/storage/agent-limits-keys';

import { createAgentLimits } from '@background/cat21/agent-limits';
import { answerCat21LimitsPort } from '@background/cat21/answer-limits-port';
import { createOneAtATime } from '@background/cat21/one-at-a-time';
import { accountsWithSpend } from '@background/cat21/spend-ledger';

type Items = Record<string, unknown>;
type Changed = (changes: Items, area: string) => void;

/** What a write meets instead of being stored at once. */
type Write = (answer: { store(): void; done(): void; fail(): void }) => void;

function full(answer: Parameters<Write>[0]) {
  answer.fail();
}

/** As Chrome gives it back: a copy, its keys in order of the alphabet. */
function sorted(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_, part: unknown) =>
      typeof part === 'object' && part !== null && !Array.isArray(part)
        ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b)))
        : part
    )
  );
}

interface AreaState {
  data: Items;
  /** What the next writes of the limits or of the held accounts meet. */
  writes: Write[];
  /** Whether storage is full: it takes no such write beyond those. */
  isFull: boolean;
  /** What reads by promise answer instead of the stored items. */
  read: null | ((items: Items) => Promise<Items>);
}

function createArea(name: string, changed: Set<Changed>) {
  const state: AreaState = { data: {}, writes: [], isFull: false, read: null };
  const area = {
    ...state,
    get(keys: string | string[] | null, done?: (items: Items) => void): Promise<Items> {
      const wanted = keys === null ? Object.keys(area.data) : [keys].flat();
      const items: Items = Object.fromEntries(
        wanted
          .filter(key => Object.hasOwn(area.data, key))
          .map(key => [key, sorted(area.data[key])])
      );
      if (done) queueMicrotask(() => done(items));
      return area.read && !done ? area.read(items) : Promise.resolve(items);
    },
    set(items: Items, done?: () => void) {
      const copies = Object.entries(items)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, sorted(value)] as const);
      function store() {
        Object.assign(area.data, Object.fromEntries(copies));
        changed.forEach(tell =>
          tell(Object.fromEntries(copies.map(([key, newValue]) => [key, { newValue }])), name)
        );
      }
      const write = Object.keys(items).some(key => key.startsWith('cat21'))
        ? (area.writes.shift() ?? (area.isFull ? full : undefined))
        : undefined;
      return new Promise<void>((resolve, reject) => {
        function answer() {
          done?.();
          resolve();
        }
        if (write) {
          write({ store, done: answer, fail: () => reject(new Error('full')) });
          return;
        }
        store();
        queueMicrotask(answer);
      });
    },
    remove(keys: string | string[], done?: () => void) {
      for (const key of [keys].flat()) delete area.data[key];
      if (done) queueMicrotask(done);
      return Promise.resolve();
    },
  };
  return area;
}

export function createLimitsWorker() {
  const changed = new Set<Changed>();
  const local = createArea('local', changed);
  const session = createArea('session', changed);

  function start() {
    return createAgentLimits({
      local,
      session,
      oneAtATime: createOneAtATime(),
      accountsWithSpend: () => accountsWithSpend(local),
    });
  }

  const worker = {
    local,
    session,
    limits: start(),
    /** While false nobody answers on a port. */
    isAnswering: true,
    /** How often a page has asked for something. */
    asked: 0,
    /** The browser ends the service worker and starts it anew. */
    restart() {
      worker.limits = start();
    },
    /** The accounts' limits as they lie in storage, after the move. */
    storeLimits(accounts: Record<string, unknown>, toCheck: string[] = []) {
      // The mark stays: other limits, but the wallet was not removed.
      const mark = local.data[AGENT_LIMITS_MOVED_KEY];
      for (const key of Object.keys(local.data)) {
        if (key.startsWith('cat21:agent-')) delete local.data[key];
      }
      const none = noAgentLimits();
      const of = mark ?? none[AGENT_LIMITS_MOVED_KEY];
      local.data[AGENT_LIMITS_KEY] = { accounts, toCheck, of };
      local.data[AGENT_LIMITS_MOVED_KEY] = of;
    },
    connect({ name }: { name: string }) {
      const toPage: ((message: unknown) => void)[] = [];
      const toWorker: ((message: unknown) => void)[] = [];
      const closed: (() => void)[] = [];
      if (worker.isAnswering && name === 'cat21-limits') {
        answerCat21LimitsPort(
          {
            postMessage: message => toPage.forEach(hear => hear(sorted(message))),
            onMessage: { addListener: hear => void toWorker.push(hear) },
          },
          { isOwnPage: () => true, limits: worker.limits }
        );
      }
      return {
        postMessage(message: unknown) {
          worker.asked += 1;
          toWorker.forEach(hear => hear(sorted(message)));
        },
        disconnect: () => undefined,
        onMessage: { addListener: (hear: (message: unknown) => void) => void toPage.push(hear) },
        onDisconnect: { addListener: (hear: () => void) => void closed.push(hear) },
      };
    },
    /** The parts of `chrome.storage` and `chrome.runtime` a page uses. */
    storage: {
      local,
      session,
      onChanged: {
        addListener: (tell: Changed) => void changed.add(tell),
        removeListener: (tell: Changed) => void changed.delete(tell),
      },
    },
  };
  return worker;
}
