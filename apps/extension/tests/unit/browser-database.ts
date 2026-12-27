/** The steps of a call. Before each a spec can hold it up or let it fail. */
type Step = 'open' | 'get' | 'put' | 'store' | 'delete';

interface FakeRequest {
  result: unknown;
  error: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded: (() => void) | null;
}

function newRequest(): FakeRequest {
  return { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
}

/**
 * One IndexedDB database for all windows of a spec, as far as `wallet-copy.ts` calls it. As in
 * the browser: opening and deleting take turns, a transaction that writes waits for the one
 * before it, it is there whole or not at all, and it can be aborted until it is being stored.
 */
export function browserDatabase(initial?: Record<string, unknown>) {
  /** By store and key; `null` without a database. */
  let stores: Map<string, Map<string, unknown>> | null = initial
    ? new Map([['copy', new Map(Object.entries(structuredClone(initial)))]])
    : null;
  const before = new Map<Step, () => Promise<void> | void>();
  const durabilities = new Array<string>();
  let turn: Promise<unknown> = Promise.resolve();
  let lastTransaction: Promise<unknown> = Promise.resolve();
  const open = new Set<{ closed: Promise<void>; tell(): void }>();

  function begin(mode: string, { durability }: { durability: string }) {
    if (mode === 'readwrite') durabilities.push(durability);
    const waiting = new Array<{ step: Step; request: FakeRequest; run(): unknown }>();
    const staged = new Map<string, Map<string, unknown>>();
    const ended = Promise.withResolvers<void>();
    const previous = lastTransaction;
    lastTransaction = ended.promise;
    let isAborted = false;
    let isStoring = false;

    const transaction = {
      error: null as unknown,
      oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null,
      abort() {
        if (isStoring || isAborted) throw new DOMException('It ended', 'InvalidStateError');
        isAborted = true;
        queueMicrotask(() => {
          transaction.onabort?.();
          ended.resolve();
        });
      },
      objectStore(name: string) {
        function add(step: Step, run: () => unknown) {
          const request = newRequest();
          waiting.push({ step, request, run });
          return request;
        }
        return {
          get: (key: string) =>
            add('get', () => structuredClone((staged.get(name) ?? stores?.get(name))?.get(key))),
          put(value: unknown, key: string) {
            const copied = structuredClone(value);
            return add('put', () => {
              const records = new Map(staged.get(name) ?? stores?.get(name));
              staged.set(name, records.set(key, copied));
            });
          },
        };
      },
    };

    async function run() {
      await previous;
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        await before.get(next.step)?.();
        if (isAborted) return;
        next.request.result = next.run();
        next.request.onsuccess?.();
        if (isAborted) return;
      }
      isStoring = true;
      if (staged.size > 0) await before.get('store')?.();
      for (const [name, records] of staged) stores?.set(name, records);
      transaction.oncomplete?.();
      ended.resolve();
    }
    void run().catch((error: unknown) => {
      if (isAborted) return;
      isStoring = false;
      transaction.error = error;
      transaction.abort();
    });
    return transaction;
  }

  function connect() {
    const closed = Promise.withResolvers<void>();
    const database = {
      onversionchange: null as (() => void) | null,
      createObjectStore(name: string) {
        stores?.set(name, new Map());
      },
      transaction: (_store: string, mode: string, options: { durability: string }) =>
        begin(mode, options),
      close() {
        open.delete(connection);
        // The browser lets its transactions end first.
        closed.resolve(lastTransaction.then(() => undefined));
      },
    };
    const connection = { closed: closed.promise, tell: () => database.onversionchange?.() };
    open.add(connection);
    return database;
  }

  function inTurn(step: Step, run: (request: FakeRequest) => Promise<void> | void) {
    const request = newRequest();
    turn = turn.then(async () => {
      try {
        await before.get(step)?.();
        await run(request);
        request.onsuccess?.();
      } catch (error) {
        request.error = error;
        request.onerror?.();
      }
    });
    return request;
  }

  return {
    before,
    /** The durability each writing transaction was asked for. */
    durabilities,
    /** What the store of the copy holds, `null` without a database. */
    all: () => stores && Object.fromEntries(structuredClone(stores.get('copy') ?? new Map())),
    put(record: unknown) {
      stores = new Map([['copy', new Map([['wallet', structuredClone(record)]])]]);
    },
    /** How many connections nobody closed. */
    openConnections: () => open.size,
    indexedDB: {
      open: () =>
        inTurn('open', request => {
          const isNew = stores === null;
          stores ??= new Map();
          request.result = connect();
          if (isNew) request.onupgradeneeded?.();
        }),
      deleteDatabase: () =>
        inTurn('delete', async () => {
          const connections = [...open];
          for (const { tell } of connections) tell();
          await Promise.all(connections.map(({ closed }) => closed));
          stores = null;
        }),
    },
  };
}
