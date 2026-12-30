/** One holder of a name after the other, over all windows, as the lock manager of the browser gives it. */
export function lockManager() {
  const last = new Map<string, Promise<unknown>>();
  return {
    /** The names somebody asked for, in order. */
    asked: new Array<string>(),
    /** How many of them wait for it or hold it. */
    open: 0,
    request<T>(name: string, callback: () => Promise<T>): Promise<T> {
      this.asked.push(name);
      this.open += 1;
      const held = (last.get(name) ?? Promise.resolve()).then(callback);
      last.set(
        name,
        held.catch(() => undefined)
      );
      const giveBack = () => {
        this.open -= 1;
      };
      void held.then(giveBack, giveBack);
      return held;
    },
  };
}

type Items = Record<string, unknown>;
type Listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

function area(name: 'local' | 'session', listeners: Set<Listener>, initial: Items) {
  const items = new Map<string, unknown>(Object.entries(structuredClone(initial)));
  /** For a step: runs before it, and can hold it up or let it fail. */
  const before = new Map<'get' | 'set' | 'remove', () => Promise<void> | void>();
  /** Every `set`, as it was asked for. */
  const writes = new Array<Items>();
  async function change(next: Items, gone: string[]) {
    const changes: Record<string, chrome.storage.StorageChange> = {};
    for (const [key, value] of Object.entries(structuredClone(next))) {
      changes[key] = { oldValue: items.get(key), newValue: value };
      items.set(key, value);
    }
    for (const key of gone) {
      if (!items.has(key)) continue;
      changes[key] = { oldValue: items.get(key) };
      items.delete(key);
    }
    if (Object.keys(changes).length === 0) return;
    // The browser tells of a change on its own, not within the call that made it.
    await Promise.resolve();
    for (const listener of [...listeners]) listener(changes, name);
  }
  return {
    before,
    writes,
    all: (): Items => structuredClone(Object.fromEntries(items)),
    put: (next: Items) => change(next, []),
    api: {
      async get(keys: string | string[] | null, callback?: (items: Items) => void) {
        await before.get('get')?.();
        const wanted = keys === null ? [...items.keys()] : [keys].flat();
        const found = structuredClone(
          Object.fromEntries(wanted.filter(key => items.has(key)).map(key => [key, items.get(key)]))
        );
        callback?.(found);
        return found;
      },
      async set(next: Items) {
        writes.push(structuredClone(next));
        await before.get('set')?.();
        await change(next, []);
      },
      async remove(keys: string | string[]) {
        await before.get('remove')?.();
        await change({}, [keys].flat());
      },
    },
  };
}

/** The storage of one browser, which every window of a spec sees, and its events. */
export function browserStorage(initial: { local?: Items; session?: Items } = {}) {
  const listeners = new Set<Listener>();
  let isTelling = true;
  function told(changes: Record<string, chrome.storage.StorageChange>, name: string) {
    if (isTelling) for (const listener of [...listeners]) listener(changes, name);
  }
  const areaListeners = new Set<Listener>([told]);
  const local = area('local', areaListeners, initial.local ?? {});
  const session = area('session', areaListeners, initial.session ?? {});
  return {
    local,
    session,
    /** The windows miss every change from here on. */
    stopTelling() {
      isTelling = false;
    },
    chromeStorage: {
      onChanged: {
        addListener: (listener: Listener) => void listeners.add(listener),
        removeListener: (listener: Listener) => void listeners.delete(listener),
      },
      local: local.api,
      session: session.api,
    },
  };
}
