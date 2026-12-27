/**
 * The second copy of the stored wallet, in a database of its own (IndexedDB). It holds the
 * encrypted Secret Key and what opens it with the password, nothing decrypted, and no
 * address, public key, site or limit. A Ledger has no Secret Key here, so it has no copy.
 *
 * The copy is read and written only in a step of `wallet-of-window.ts`, inside its lock. A
 * change goes in one order: the copy is emptied, the stored wallet changes, the new copy is
 * made. So no copy under an older password is left once the wallet has a new one. The name of
 * the wallet before is on the list of the copy only from the last step on: a list that names
 * the stored wallet would stop the next start.
 */
import { isDeepEqual, unique } from 'remeda';

import type { GoneWallets } from './wallet-notes';
import { walletIdOf } from './wallet-of-window';
import { otherPieces, piecesIn } from './wallet-pieces';

/** One encrypted Secret Key, as the slice `softwareKeys` holds it. */
interface CopiedKey {
  /** The fingerprint of the wallet. */
  id: string;
  encryptedSecretKey: string;
}

/** What `walletIdOf` names a wallet by, so the copy has the name of the wallet it is of. */
interface CopiedWallet {
  /** A key without one is opened with the password alone. */
  salt?: string;
  keys: readonly CopiedKey[];
}

const RECORD_VERSION = 1;

export interface CopyRecord {
  /** The layout of the record. A higher number is of a newer version of the wallet. */
  version: typeof RECORD_VERSION;
  /** `null` once it is emptied. Its name is worked out from it and stored nowhere. */
  wallet: CopiedWallet | null;
  gone: GoneWallets;
}

type ReadCopy =
  | { is: 'none' }
  | { is: 'record'; record: CopyRecord }
  | { is: 'newer' }
  /**
   * Of the layout of today, and it or only its list cannot be read, or something of a wallet is in
   * it where nothing should be. `content` is all of it, to put aside, `id` names the wallet that can
   * still be read in it, and `pieces` are what can be recognised beside that wallet. `record` is the
   * wallet and the list when both can be read and only such pieces are beside them.
   */
  | {
      is: 'unreadable';
      content: unknown;
      id: string | null;
      pieces: readonly unknown[];
      record: CopyRecord | null;
    };

/** What a call may take out. It fails, and changes nothing, when anything else is there. */
interface MayTake {
  wallets: readonly string[];
  /**
   * Once it is put aside, or for a removal a person confirmed. A wallet that can still be read in
   * it has to be named all the same.
   */
  isUnreadableToo: boolean;
}

/**
 * Every call ends in time, and before that once `until` aborts, which is for a caller with one
 * deadline for several calls. A write that does not is taken back, or, once the browser stores it,
 * it lands before anybody can look again; so does a deletion. A write looks at what is there in
 * its own transaction, which has the strictest durability there is. A deletion has no transaction
 * and looks in one before it: nobody writes between the two, because the caller has the lock of
 * the stored wallet. A record of a newer version is never written over and never deleted.
 */
interface WalletCopy {
  /** Fails when the database gives no answer. */
  read(until?: AbortSignal): Promise<ReadCopy>;
  /** Answers once the record was read back. The list that is there stays part of it. */
  write(record: CopyRecord, mayTake: MayTake, until?: AbortSignal): Promise<void>;
  /**
   * Answers once it read back that no wallet is there. When the wallet cannot be taken out,
   * the whole database is deleted, with the list, which the local storage has.
   */
  empty(gone: GoneWallets, mayTake: MayTake, until?: AbortSignal): Promise<void>;
}

const DATABASE = 'cat21-wallet-copy';
/** The one store, and the one record in it. */
const STORE = 'copy';
const RECORD = 'wallet';

/**
 * How long one call may take. It is less than `BESIDE_LIMIT_MS`, so a step whose first call gets
 * no answer can still write what follows from that. Two calls without an answer, one before a
 * change and one after it, take no longer than `READ_LIMIT_MS`, which another window waits for its
 * start. A database that answers slowly can take longer: then only `BESIDE_LIMIT_MS` ends each of
 * the two steps, and a window that starts meanwhile may have to be loaded again.
 *
 * @knipignore -- also read by the spec, which knip does not count.
 */
export const COPY_LIMIT_MS = 2_000;

//
// What is in the record

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFilledText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** `walletIdOf` of a state with this wallet in it. */
export function idOfCopied({ salt, keys }: CopiedWallet) {
  const entities = Object.fromEntries(keys.map(key => [key.id, key]));
  return walletIdOf({ softwareKeys: { salt, entities } });
}

/** `undefined` when it is none. */
function readWallet(value: unknown): CopiedWallet | undefined {
  if (!isRecord(value) || !Array.isArray(value.keys) || value.keys.length === 0) return undefined;
  const { salt } = value;
  if (salt !== undefined && !isFilledText(salt)) return undefined;
  const keys = value.keys.flatMap((key: unknown): CopiedKey[] => {
    if (!isRecord(key) || !isFilledText(key.id) || !isFilledText(key.encryptedSecretKey)) return [];
    return [{ id: key.id, encryptedSecretKey: key.encryptedSecretKey }];
  });
  if (keys.length !== value.keys.length) return undefined;
  return salt === undefined ? { keys } : { salt, keys };
}

function readRecord(content: unknown): ReadCopy {
  if (content === undefined) return { is: 'none' };
  if (!isRecord(content))
    return { is: 'unreadable', content, id: null, pieces: piecesIn(content), record: null };
  const { version, gone } = content;
  if (typeof version === 'number' && version > RECORD_VERSION) return { is: 'newer' };
  const wallet = content.wallet === null ? null : readWallet(content.wallet);
  const isListed = Array.isArray(gone) && gone.every(isFilledText);
  const own = wallet ? [wallet.salt, ...wallet.keys.flatMap(key => Object.values(key))] : [];
  const pieces = otherPieces(piecesIn(content), own);
  const isRead = version === RECORD_VERSION && wallet !== undefined && isListed;
  const record: CopyRecord | null = isRead ? { version, wallet, gone } : null;
  if (record === null || pieces.length > 0) {
    return { is: 'unreadable', content, id: wallet ? idOfCopied(wallet) : null, pieces, record };
  }
  return { is: 'record', record };
}

/**
 * The wallet of a state in the layout of today, for its copy. `null` without a Secret Key, and
 * also when the copy would have another name than the state: then they could not be compared.
 */
export function copiedWalletOf(root: unknown): CopiedWallet | null {
  if (!isRecord(root) || !isRecord(root.softwareKeys)) return null;
  const { salt, entities } = root.softwareKeys;
  if (!isRecord(entities)) return null;
  const keys = Object.entries(entities).flatMap(([id, key]): CopiedKey[] =>
    isRecord(key) && isFilledText(key.encryptedSecretKey)
      ? [{ id, encryptedSecretKey: key.encryptedSecretKey }]
      : []
  );
  if (keys.length === 0) return null;
  const wallet = isFilledText(salt) ? { salt, keys } : { keys };
  return idOfCopied(wallet) === walletIdOf(root) ? wallet : null;
}

//
// The database

/** Something else is there than the caller may take out. Nothing was changed. */
class OtherCopyError extends Error {
  constructor() {
    super('The copy holds something else');
    this.name = 'OtherCopyError';
  }
}

function assertMayTake(there: ReadCopy, { wallets, isUnreadableToo }: MayTake) {
  switch (there.is) {
    case 'none':
      return;
    case 'record': {
      const { wallet } = there.record;
      if (wallet === null) return;
      const id = idOfCopied(wallet);
      if (id === null || !wallets.includes(id)) throw new OtherCopyError();
      return;
    }
    case 'unreadable':
      if (!isUnreadableToo) throw new OtherCopyError();
      if (there.id !== null && !wallets.includes(there.id)) throw new OtherCopyError();
      return;
    default:
      throw new OtherCopyError();
  }
}

function asError(cause: unknown) {
  return cause instanceof Error ? cause : new Error('The copy failed', { cause });
}

/** Runs all steps of one call, which end when `limit` aborts. */
async function inTime<T>(
  until: AbortSignal | undefined,
  steps: (limit: AbortSignal) => Promise<T>
): Promise<T> {
  until?.throwIfAborted();
  const limit = new AbortController();
  function endEarly() {
    limit.abort(until?.reason);
  }
  until?.addEventListener('abort', endEarly);
  const timer = setTimeout(
    () => limit.abort(new Error(`The copy gave no answer in ${COPY_LIMIT_MS} ms`)),
    COPY_LIMIT_MS
  );
  try {
    return await steps(limit.signal);
  } finally {
    until?.removeEventListener('abort', endEarly);
    clearTimeout(timer);
  }
}

/** Opened and closed for each transaction, so nobody holds it open while it is deleted. */
function openDatabase(limit: AbortSignal): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    limit.throwIfAborted();
    limit.addEventListener('abort', () => reject(asError(limit.reason)));
    // Without a version it opens whatever is there, also what a newer version of the wallet made.
    const request = indexedDB.open(DATABASE);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(asError(request.error));
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      if (limit.aborted) database.close();
      else resolve(database);
    };
  });
}

/**
 * Reads the record, and with `change` writes the one it answers in the same transaction. When
 * `change` throws, nothing is written.
 */
async function inTransaction(
  limit: AbortSignal,
  change?: (there: ReadCopy) => CopyRecord
): Promise<ReadCopy> {
  const database = await openDatabase(limit);
  try {
    return await new Promise((resolve, reject) => {
      limit.throwIfAborted();
      // "strict": the browser says complete only once the record is on the disk.
      const transaction = database.transaction(STORE, change ? 'readwrite' : 'readonly', {
        durability: 'strict',
      });
      const records = transaction.objectStore(STORE);
      const request = records.get(RECORD);
      let there: ReadCopy = { is: 'none' };
      let failure: unknown = null;
      let hasEnded = false;
      request.onsuccess = () => {
        try {
          there = readRecord(request.result);
          if (change) records.put(change(there), RECORD);
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => {
        hasEnded = true;
        resolve(there);
      };
      transaction.onabort = () => {
        hasEnded = true;
        reject(asError(failure ?? transaction.error));
      };
      limit.addEventListener('abort', () => {
        if (hasEnded) return;
        reject(asError(limit.reason));
        try {
          transaction.abort();
        } catch (error) {
          // It is being stored already. Whoever looks next waits for it in the browser.
          if (!(error instanceof DOMException)) throw error;
        }
      });
    });
  } finally {
    database.close();
  }
}

/**
 * Nobody can take it back. When it comes late, every call after it still waits for it in the
 * browser, so it never takes a record that was written later.
 */
function deleteDatabase(limit: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    limit.throwIfAborted();
    limit.addEventListener('abort', () => reject(asError(limit.reason)));
    const request = indexedDB.deleteDatabase(DATABASE);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(asError(request.error));
  });
}

async function store(limit: AbortSignal, record: CopyRecord, mayTake: MayTake) {
  let written = record;
  await inTransaction(limit, there => {
    assertMayTake(there, mayTake);
    const listed = there.is === 'record' ? there.record.gone : [];
    written = { ...record, gone: unique([...listed, ...record.gone]) };
    return written;
  });
  const now = await inTransaction(limit);
  if (now.is !== 'record' || !isDeepEqual(now.record, written)) {
    throw new Error('The copy is not what was written');
  }
}

export const walletCopy: WalletCopy = {
  read: until => inTime(until, limit => inTransaction(limit)),

  write: (record, mayTake, until) => inTime(until, limit => store(limit, record, mayTake)),

  empty: (gone, mayTake, until) =>
    inTime(until, async limit => {
      try {
        await store(limit, { version: RECORD_VERSION, wallet: null, gone }, mayTake);
        return;
      } catch (error) {
        if (error instanceof OtherCopyError || limit.aborted) throw error;
      }
      // Only what the caller named is deleted, and a copy without a wallet stays as it is.
      const there = await inTransaction(limit);
      assertMayTake(there, mayTake);
      if (there.is === 'none' || (there.is === 'record' && there.record.wallet === null)) return;
      await deleteDatabase(limit);
      const now = await inTransaction(limit);
      if (now.is !== 'none') throw new Error('The copy is still there');
    }),
};
