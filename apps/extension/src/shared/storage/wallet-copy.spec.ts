/**
 * @test-kind unit
 * Real:   wallet-copy.ts
 * Faked:  IndexedDB, as far as the calls go
 * Proves: what the copy holds, and that it loses no wallet nobody named
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { browserDatabase } from '../../../tests/unit/browser-database';
import states from '../../../tests/unit/stored-states.json';
import {
  COPY_LIMIT_MS,
  type CopyRecord,
  copiedWalletOf,
  idOfCopied,
  walletCopy,
} from './wallet-copy';
import { walletIdOf } from './wallet-of-window';

const walletA = { salt: 'salt A', keys: [{ id: 'aaaa', encryptedSecretKey: 'encrypted A' }] };
const walletB = { salt: 'salt B', keys: [{ id: 'bbbb', encryptedSecretKey: 'encrypted B' }] };
const A = idOfCopied(walletA) ?? '';
const B = idOfCopied(walletB) ?? '';
const nothing = { wallets: [], isUnreadableToo: false };
const onlyA = { wallets: [A], isUnreadableToo: false };
const unreadableToo = { wallets: [A], isUnreadableToo: true };

function recordOf(wallet: CopyRecord['wallet'], ...gone: string[]): CopyRecord {
  return { version: 1, wallet, gone };
}
const damagedList = { ...recordOf(walletA), gone: 'no list' };
const newer = { ...recordOf(walletA), version: 2 };

let database: ReturnType<typeof browserDatabase>;
function start(record?: unknown) {
  database = browserDatabase(record === undefined ? undefined : { wallet: record });
  vi.stubGlobal('indexedDB', database.indexedDB);
}
function never() {
  return new Promise<void>(() => undefined);
}
function fails() {
  throw new DOMException('The disk is full', 'QuotaExceededError');
}

beforeEach(() => {
  vi.useFakeTimers();
  start();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what is in the copy', () => {
  it('is the number of its layout, the encrypted Secret Key with its salt and fingerprint, and the list, nothing else', async () => {
    const wallet = copiedWalletOf(states['a new wallet']);
    await walletCopy.write({ version: 1, wallet, gone: [B] }, nothing);
    const { salt, entities } = states['a new wallet'].softwareKeys;
    const [key] = Object.values(entities);
    expect(database.all()).toEqual({
      wallet: {
        version: 1,
        wallet: { salt, keys: [{ id: key.id, encryptedSecretKey: key.encryptedSecretKey }] },
        gone: [B],
      },
    });
  });

  const withKey = Object.entries(states).filter(([name]) => name !== 'a wallet on a Ledger');
  it.each(withKey)('has the name of the stored wallet: %s', (_name, state) => {
    const wallet = copiedWalletOf(state);
    expect(wallet).not.toBeNull();
    expect(wallet && idOfCopied(wallet)).toBe(walletIdOf(state));
  });

  it('is nothing for a Ledger, and only the Secret Key for a state that holds both', () => {
    const { ledger } = { ledger: { entities: { x: { id: 'x', type: 'ledger' } }, ids: ['x'] } };
    const state = states['a new wallet'];
    expect(copiedWalletOf(states['a wallet on a Ledger'])).toBeNull();
    expect(copiedWalletOf({ ...state, ledger })).toEqual(copiedWalletOf(state));
  });

  it('is nothing for a state whose name it would not have', () => {
    const state = { ...states['a new wallet'], keys: { entities: { x: { salt: 'another' } } } };
    expect(copiedWalletOf(state)).toBeNull();
  });

  it('has no salt when the stored wallet has none', () => {
    const softwareKeys = { salt: '', entities: { aaaa: { encryptedSecretKey: 'encrypted A' } } };
    expect(copiedWalletOf({ softwareKeys })).toEqual({ keys: walletA.keys });
  });
});

const calls = {
  read: (until?: AbortSignal) => walletCopy.read(until),
  write: (until?: AbortSignal) => walletCopy.write(recordOf(walletA), onlyA, until),
  empty: (until?: AbortSignal) => walletCopy.empty([A], onlyA, until),
};

describe('the database of the copy', () => {
  describe.each(Object.entries(calls))('asked to %s', (name, call) => {
    const steps: ('open' | 'get' | 'put' | 'store')[] =
      name === 'read' ? ['open', 'get'] : ['open', 'get', 'put', 'store'];
    it.each(steps)('ends in time when the browser never answers: %s', async step => {
      start(recordOf(walletA));
      database.before.set(step, never);
      const outcome = call().then(
        () => 'done',
        (error: unknown) => String(error)
      );
      let isOver = false;
      void outcome.then(() => (isOver = true));
      await vi.advanceTimersByTimeAsync(COPY_LIMIT_MS - 1);
      expect(isOver).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toContain('gave no answer');
      expect(database.openConnections()).toBe(0);
    });

    it('ends before that with the deadline of its caller, and begins nothing after it', async () => {
      start(recordOf(walletA));
      database.before.set('open', never);
      const caller = new AbortController();
      const outcome = expect(call(caller.signal)).rejects.toThrow('the time of the caller');
      caller.abort(new Error('the time of the caller'));
      await outcome;
      const opens = vi.fn(never);
      database.before.set('open', opens);
      await expect(call(caller.signal)).rejects.toThrow('the time of the caller');
      expect(opens).not.toHaveBeenCalled();
    });
  });

  it('is empty before anything was written', async () => {
    expect(await walletCopy.read()).toEqual({ is: 'none' });
  });

  it('answers what was written, also in another window', async () => {
    await walletCopy.write(recordOf(walletA, B), nothing);
    vi.resetModules();
    const other = await import('./wallet-copy');
    expect(await other.walletCopy.read()).toEqual({ is: 'record', record: recordOf(walletA, B) });
  });

  it('answers a write only once the record was read back', async () => {
    let reads = 0;
    database.before.set('get', () => {
      reads += 1;
      // The disk took the record and has another one now.
      if (reads === 2) database.put(recordOf(null));
    });
    await expect(walletCopy.write(recordOf(walletA), nothing)).rejects.toThrow('not what was');
    expect(reads).toBe(2);
  });

  it('takes a write back that does not end in time', async () => {
    const answer = Promise.withResolvers<void>();
    database.before.set('put', () => answer.promise);
    const write = walletCopy.write(recordOf(walletA), nothing).catch(() => 'failed');
    await vi.advanceTimersByTimeAsync(COPY_LIMIT_MS);
    expect(await write).toBe('failed');
    answer.resolve();
    await vi.advanceTimersByTimeAsync(COPY_LIMIT_MS);
    expect(await walletCopy.read()).toEqual({ is: 'none' });
  });

  it('writes nothing into a database that opens too late, and closes it', async () => {
    const answer = Promise.withResolvers<void>();
    database.before.set('open', () => answer.promise);
    const write = walletCopy.write(recordOf(walletA), nothing).catch(() => 'failed');
    await vi.advanceTimersByTimeAsync(COPY_LIMIT_MS);
    expect(await write).toBe('failed');
    answer.resolve();
    expect(await walletCopy.read()).toEqual({ is: 'none' });
    expect(database.openConnections()).toBe(0);
  });

  it('has a write that is being stored as the time ends land before anybody looks again', async () => {
    const answer = Promise.withResolvers<void>();
    database.before.set('store', () => answer.promise);
    const write = walletCopy.write(recordOf(walletA), nothing).catch(() => 'failed');
    await vi.advanceTimersByTimeAsync(COPY_LIMIT_MS);
    expect(await write).toBe('failed');
    const read = walletCopy.read();
    answer.resolve();
    expect(await read).toEqual({ is: 'record', record: recordOf(walletA) });
  });

  it('has a deletion that comes late take no record that was written after it', async () => {
    start(recordOf(walletA));
    const answer = Promise.withResolvers<void>();
    database.before.set('put', fails);
    database.before.set('delete', () => answer.promise);
    const empty = walletCopy.empty([A], onlyA).catch(() => 'failed');
    await vi.advanceTimersByTimeAsync(COPY_LIMIT_MS);
    expect(await empty).toBe('failed');
    database.before.clear();
    const write = walletCopy.write(recordOf(walletB), nothing);
    answer.resolve();
    await write;
    expect(await walletCopy.read()).toEqual({ is: 'record', record: recordOf(walletB) });
  });

  it('is not known when it does not answer or fails, which is not the same as empty', async () => {
    database.before.set('open', fails);
    await expect(walletCopy.read()).rejects.toThrow('The disk is full');
    database.before.clear();
    database.before.set('get', fails);
    await expect(walletCopy.read()).rejects.toThrow('The disk is full');
    vi.stubGlobal('indexedDB', undefined);
    await expect(walletCopy.read()).rejects.toThrow();
  });

  it.each([
    ['a text', 'something', []],
    ['nothing', null, []],
    [
      'a wallet without a key',
      { ...recordOf(walletA), wallet: { salt: 'a salt', keys: [] } },
      ['a salt'],
    ],
    [
      'a key that is no text',
      { ...recordOf(null), wallet: { keys: [{ ...walletA.keys[0], encryptedSecretKey: 7 }] } },
      [walletA.keys[0]?.id, 7],
    ],
    [
      'one of two keys that is none',
      { ...recordOf(null), wallet: { keys: [...walletA.keys, null] } },
      Object.values(walletA.keys[0] ?? {}),
    ],
    [
      'a salt that is no text',
      { ...recordOf(null), wallet: { ...walletA, salt: 7 } },
      [7, ...Object.values(walletA.keys[0] ?? {})],
    ],
    ['no wallet at all', { version: 1, gone: [] }, []],
  ])(
    'is unreadable with all of its content when the record is %s',
    async (_says, content, pieces) => {
      start(content);
      const found = await walletCopy.read();
      const pieceList = expect.any(Array);
      expect(found).toEqual({
        is: 'unreadable',
        content,
        id: null,
        pieces: pieceList,
        record: null,
      });
      expect(found.is === 'unreadable' && new Set(found.pieces)).toEqual(new Set(pieces));
    }
  );

  it.each([
    ['is none', damagedList],
    ['holds something else than names', { ...recordOf(walletA), gone: [A, 7] }],
  ])('is unreadable when its list %s, and names the wallet in it', async (_says, content) => {
    start(content);
    expect(await walletCopy.read()).toEqual({
      is: 'unreadable',
      content,
      id: A,
      pieces: [],
      record: null,
    });
  });

  it('is unreadable when a piece of another wallet is beside a wallet or a list that can be read, and has both', async () => {
    const rest = { encryptedSecretKey: 'of another one' };
    for (const [record, id] of [
      [recordOf(walletA), A],
      [recordOf(null), null],
    ] as const) {
      start({ ...record, rest });
      const content = { ...record, rest };
      const pieces = ['of another one'];
      expect(await walletCopy.read()).toEqual({ is: 'unreadable', content, id, pieces, record });
    }
  });

  it('is of a newer version when its number is higher, whatever else is in it', async () => {
    start({ version: 2, something: 'else' });
    expect(await walletCopy.read()).toEqual({ is: 'newer' });
  });

  it.each([undefined, null, '2', 0])(
    'is unreadable, not of a newer version, when its number is %s',
    async version => {
      const content = { ...recordOf(walletA), version };
      start(content);
      expect(await walletCopy.read()).toEqual({
        is: 'unreadable',
        content,
        id: A,
        pieces: [],
        record: null,
      });
    }
  );

  describe.each([
    ['holds a wallet the caller did not name', recordOf(walletB), onlyA],
    ['holds one beside a full disk', recordOf(walletB), onlyA],
    ['is unreadable, unless the caller says so', damagedList, onlyA],
    [
      'is unreadable with a wallet nobody named',
      damagedList,
      { wallets: [B], isUnreadableToo: true },
    ],
    [
      'is of a newer version, whatever the caller says',
      newer,
      { wallets: [A], isUnreadableToo: true },
    ],
  ])('that %s', (says, content, mayTake) => {
    beforeEach(() => {
      start(content);
      if (says.includes('full disk')) database.before.set('put', fails);
    });

    it('is not written', async () => {
      await expect(walletCopy.write(recordOf(walletA), mayTake)).rejects.toThrow('something else');
      expect(database.all()).toEqual({ wallet: content });
    });

    it('is neither emptied nor deleted', async () => {
      await expect(walletCopy.empty([A], mayTake)).rejects.toThrow('something else');
      expect(database.all()).toEqual({ wallet: content });
    });
  });

  it('is written and emptied when it is unreadable and the caller says so', async () => {
    start(damagedList);
    await walletCopy.write(recordOf(walletB, A), unreadableToo);
    expect(database.all()).toEqual({ wallet: recordOf(walletB, A) });
    start(damagedList);
    await walletCopy.empty([A], unreadableToo);
    expect(database.all()).toEqual({ wallet: recordOf(null, A) });
  });

  it('is emptied without a name when it is unreadable and no wallet can be read in it', async () => {
    start('something');
    await walletCopy.empty([A], { wallets: [], isUnreadableToo: true });
    expect(database.all()).toEqual({ wallet: recordOf(null, A) });
  });

  it('is written and emptied with the strictest durability', async () => {
    await walletCopy.write(recordOf(walletA), nothing);
    await walletCopy.empty([A], onlyA);
    expect(database.durabilities).toEqual(['strict', 'strict']);
  });

  it('keeps the list when the wallet is taken out, and when another one is written', async () => {
    start(recordOf(walletA, 'one before'));
    await walletCopy.empty([A], onlyA);
    expect(database.all()).toEqual({ wallet: recordOf(null, 'one before', A) });
    await walletCopy.write(recordOf(walletB), nothing);
    expect(database.all()).toEqual({ wallet: recordOf(walletB, 'one before', A) });
  });

  it('is deleted when the wallet the caller named cannot be taken out', async () => {
    start(recordOf(walletA));
    database.before.set('put', fails);
    await walletCopy.empty([A], onlyA);
    expect(database.all()).not.toMatchObject({ wallet: expect.anything() });
    expect(await walletCopy.read()).toEqual({ is: 'none' });
  });

  it('is not deleted when no wallet is in it', async () => {
    start(recordOf(null, B));
    database.before.set('put', fails);
    await walletCopy.empty([A], onlyA);
    expect(database.all()).toEqual({ wallet: recordOf(null, B) });
  });

  it('fails to empty when it can be neither written nor deleted', async () => {
    start(recordOf(walletA));
    database.before.set('put', fails);
    database.before.set('delete', fails);
    await expect(walletCopy.empty([A], onlyA)).rejects.toThrow('The disk is full');
    expect(database.all()).toEqual({ wallet: recordOf(walletA) });
  });

  it('answers that it is empty only once that was read back', async () => {
    start(recordOf(walletA));
    // It takes every write and every deletion, and still holds the wallet.
    database.before.set('get', () => database.put(recordOf(walletA)));
    await expect(walletCopy.empty([A], onlyA)).rejects.toThrow('still there');
  });
});
