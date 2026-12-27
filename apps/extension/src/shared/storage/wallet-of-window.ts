/**
 * The one place that writes the stored wallet. A window writes only the wallet it was
 * opened with: the wallet of a state has a name (`walletIdOf`), and every step here reads
 * what is stored again and compares the names before it writes.
 *
 * Every step runs whole inside one Web Lock, for all windows and the service worker
 * together. Inside it only the browser's storage is called: no message, no network and
 * no other lock, and nobody who holds another lock asks for this one. A call of the
 * storage that never answers keeps the lock, because a write that lands after a release
 * would no longer be one step with its comparison. The clean-up at the start of a window
 * asks the session only with a time limit (`readSession`): a read writes nothing later.
 */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

import { WALLET_NOTES_KEY, type WalletNotes, readNotes } from './wallet-notes';

/** The state redux-persist stores (`persistConfig`). */
const ROOT_KEY = 'persist:root';
const LOCK_NAME = 'cat21-stored-wallet';
/** The layout this build stores the state in: the last of `migrations.ts`. */
export const STATE_VERSION = 3;

/** How long a window waits for what is stored. Its start has no other limit, see `state-at-start.ts`. */
export const READ_LIMIT_MS = 4_000;
/**
 * How long a person waits for a wallet to be stored or removed: "about the limit for
 * keeping the user's attention focused on the dialogue",
 * https://www.nngroup.com/articles/response-times-3-important-limits/
 */
export const CHANGE_LIMIT_MS = 10_000;
/**
 * How long one call of `Beside` may take, with all it does there. It is less than
 * `READ_LIMIT_MS`, because a window that starts meanwhile waits for the same lock.
 */
export const BESIDE_LIMIT_MS = 3_000;

type WalletRefusal =
  /** Another wallet is stored than the window's, or none any more. */
  | 'changed'
  /** What is stored cannot be read, so nothing is known about it. */
  | 'unreadable'
  /** The storage did not answer in time. Nothing was written, and nothing is later. */
  | 'silent'
  /** A write had begun, and it is not known whether it landed. */
  | 'unknown';

export class StoredWalletError extends Error {
  constructor(
    readonly refusal: WalletRefusal,
    options?: { cause: unknown }
  ) {
    super(refusal, options);
    this.name = 'StoredWalletError';
  }
}

/** The stored wallet itself is damaged (`isDamaged`), so loading again changes nothing. */
export class DamagedWalletError extends StoredWalletError {
  constructor() {
    super('unreadable');
  }
}

interface StoredWallet {
  root: unknown;
  /** `null` without a wallet, `undefined` when nobody can say which one it is. */
  id: string | null | undefined;
}

/** What is about to be stored. */
interface NextWallet extends StoredWallet {
  /** The words of the stored wallet stay, and only their password is a new one. */
  isSameWallet: boolean;
}

/** What is stored, with the notes beside it. */
interface StoredNow extends StoredWallet {
  /** `undefined` when they cannot be read. */
  notes: WalletNotes | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The first version of the state is stored as text, and so is each of its slices. */
function fromText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function hasEntries(stored: unknown): boolean {
  const slice = fromText(stored);
  if (slice === undefined || slice === null) return false;
  if (!isRecord(slice)) return true;
  if ('ids' in slice || 'entities' in slice) {
    const { ids = [], entities = {} } = slice;
    const isEmptyList = Array.isArray(ids) && ids.length === 0;
    return !isEmptyList || !isRecord(entities) || Object.keys(entities).length > 0;
  }
  return Object.values(slice).some(hasEntries);
}

/**
 * The slices a wallet is in, those of older layouts included (`migrations.ts`). A state
 * with settings only holds none. One that cannot be understood counts as a wallet.
 */
const walletSlices = ['wallets', 'softwareKeys', 'keychains', 'keys', 'ledger'];

export function holdsWallet(stored: unknown): boolean {
  const root = fromText(stored);
  if (root === undefined || root === null) return false;
  if (!isRecord(root)) return true;
  return walletSlices.some(name => hasEntries(root[name]));
}

function isFilledText(value: unknown) {
  return typeof value === 'string' && value !== '';
}

/** The encrypted Secret Keys and their salts, wherever a layout keeps them. */
function secretsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(secretsIn);
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([name, entry]) =>
    (name === 'encryptedSecretKey' || name === 'salt') && isFilledText(entry)
      ? [`${name}:${entry}`]
      : secretsIn(entry)
  );
}

/**
 * Names the wallet of a state; null when it holds none. A wallet that is stored gets a
 * random salt, so its encrypted Secret Key is like no other, also for the same words. The
 * migrations and a corrected fingerprint move both and change neither, so the name stays.
 * A Ledger has no Secret Key here, and all of them have one name.
 */
export function walletIdOf(stored: unknown): string | null {
  if (!holdsWallet(stored)) return null;
  const root = fromText(stored);
  const slices = isRecord(root) ? walletSlices.map(name => fromText(root[name])) : [];
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(secretsIn(slices).sort()))));
}

/** The one name of every wallet on a Ledger. */
export const ledgerId = walletIdOf({
  wallets: { ids: ['0'], entities: { 0: { type: 'ledger' } } },
});

/**
 * Whether a slice holds an encrypted Secret Key that is no text, or its salt is none. The
 * salt stands beside the keys, in older layouts in the key itself, where a Ledger is a key
 * too. A key without a salt can be read: `decryptMnemonic` tries the password alone then, also
 * for an empty salt or `null`.
 */
function hasUnreadableKey(slice: unknown): boolean {
  if (!hasEntries(slice)) return false;
  if (!isRecord(slice) || !isRecord(slice.entities)) return true;
  const keys = Object.values(slice.entities);
  return (
    keys.length === 0 ||
    keys.some(key => {
      if (!isRecord(key)) return true;
      if (key.type === 'ledger') return false;
      const salts = [key.salt, slice.salt].filter(Boolean);
      return ![key.encryptedSecretKey, ...salts].every(isFilledText);
    })
  );
}

function isSoftwareWallet(wallet: unknown) {
  return isRecord(wallet) && wallet.type === 'software';
}

/**
 * The name of the wallet of a state, `undefined` when what makes it cannot be read. Two
 * states without a readable key would have one name, and that is also the one of a Ledger.
 */
function idIn(stored: unknown): string | null | undefined {
  if (!holdsWallet(stored)) return null;
  const root = fromText(stored);
  if (!isRecord(root)) return undefined;
  const [softwareKeys, keys, wallets] = [root.softwareKeys, root.keys, root.wallets].map(fromText);
  if (hasUnreadableKey(softwareKeys) || hasUnreadableKey(keys)) return undefined;
  const listed = isRecord(wallets) && isRecord(wallets.entities) ? wallets.entities : {};
  const isKeyMissing = !hasEntries(softwareKeys) && Object.values(listed).some(isSoftwareWallet);
  return isKeyMissing ? undefined : walletIdOf(stored);
}

/**
 * Whether nobody can name the stored wallet although its state has the very layout this build
 * writes. A state of another layout, or without a version, may hold a wallet another build
 * or a migration can read, so it never counts as damaged.
 */
function isDamaged({ root, id }: StoredWallet) {
  if (id !== undefined || !isRecord(root) || !isRecord(root._persist)) return false;
  return root._persist.version === STATE_VERSION;
}

/** A state without a name is never the one that is meant, also when a message brings no name. */
function isNamed({ id }: StoredWallet, name: string | null) {
  return id !== undefined && id === name;
}

/**
 * Whether the removal of the stored wallet has begun, or nobody can say that it has not. The
 * wallet opens nothing and signs nothing then.
 */
function isGoing({ id, notes }: StoredNow) {
  return notes === undefined || (notes.begun !== null && notes.begun === id);
}

async function readStored(): Promise<StoredNow> {
  let stored: Record<string, unknown>;
  try {
    stored = await chrome.storage.local.get([ROOT_KEY, WALLET_NOTES_KEY]);
  } catch (cause) {
    throw new StoredWalletError('unreadable', { cause });
  }
  const root = stored[ROOT_KEY];
  return { root, id: idIn(root), notes: readNotes(stored[WALLET_NOTES_KEY]) };
}

/** Everything in the local storage. */
function readAll(): Promise<Record<string, unknown>> {
  return chrome.storage.local.get(null);
}

async function inTurn<T>(step: () => Promise<T>): Promise<T> {
  return await navigator.locks.request(LOCK_NAME, step);
}

/**
 * Ends after `limitMs`, also while it waits for its turn. A step that ran out of time
 * writes nothing later: it says with `begin` that a write comes, and that fails then. So does
 * `assertInTime`, for a step that has not come to its write yet.
 */
async function inTurnWithin<T>(
  limitMs: number,
  step: (begin: () => void, assertInTime: () => void) => Promise<T>
) {
  let hasBegun = false;
  let isOver = false;
  function assertInTime() {
    if (isOver) throw new StoredWalletError('silent');
  }
  const timeUp = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    isOver = true;
    timeUp.reject(new StoredWalletError(hasBegun ? 'unknown' : 'silent'));
  }, limitMs);
  try {
    return await Promise.race([
      inTurn(async () => {
        assertInTime();
        return step(() => {
          assertInTime();
          hasBegun = true;
        }, assertInTime);
      }),
      timeUp.promise,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The name of the stored wallet, for the service worker; null without one or when nobody can say
 * it, and also once its removal has begun.
 */
export async function storedWalletId(): Promise<string | null> {
  const stored = await readStored();
  return isGoing(stored) ? null : (stored.id ?? null);
}

/** Runs a step that writes something of the wallet `id` names, while that wallet is stored. */
export function whileWalletIs<T>(id: string | null, step: () => Promise<T>): Promise<T> {
  return inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    if (!isNamed(await readStored(), id)) throw new StoredWalletError('changed');
    begin();
    return step();
  });
}

/**
 * What lies beside the stored wallet: its second copy, and the notes that say what became of a
 * wallet. It is handed in, and each step here calls it inside its turn of the lock.
 *
 * Every call ends once the `limit` of its turn aborts, after `BESIDE_LIMIT_MS`, and begins no
 * write from then on. The two that come before a write are waited for. The others only follow
 * what is known already: when one fails or takes longer, `whenNotDone` hears it and the step goes
 * on. A write of a note that has begun is always waited for, so none lands after the turn.
 */
interface BesideTurn {
  limit: AbortSignal;
  /** Stores entries beside the wallet. It fails once the limit is over. */
  note(entries: Record<string, unknown>): Promise<void>;
  /** The notes as they are stored now. */
  notes(): Promise<WalletNotes | undefined>;
  /** Everything in the local storage. */
  all(): Promise<Record<string, unknown>>;
}

export interface Beside {
  /**
   * Before `next` is stored, where `before` is. It answers what goes into the same write. When it
   * fails, nothing is stored.
   */
  beforeStoring(
    next: NextWallet,
    before: StoredNow,
    turn: BesideTurn
  ): Promise<Record<string, unknown>>;
  /** Once `next` is stored. */
  afterStoring(next: StoredWallet, before: StoredNow, turn: BesideTurn): Promise<void>;
  /**
   * After `beforeStoring`, also when that failed: `next` was not stored, and `before` was read
   * again and is still there. Without that nobody knows what is stored, and nothing is called.
   */
  notStored(next: StoredWallet, before: StoredNow, turn: BesideTurn): Promise<void>;
  /**
   * Before anything of the wallet goes. When it fails, nothing is removed. `endUnlock` ends the
   * unlock already here; without it, it ends right after the wallet is gone. It answers what has
   * to be stored in the very write in which the wallet goes, and nothing when no write has to be
   * both. Then nothing of it is there while the wallet is, and it is there once the wallet is not.
   */
  beforeRemoval(
    stored: StoredNow,
    turn: BesideTurn,
    endUnlock: () => Promise<void>
  ): Promise<Record<string, unknown>>;
  /**
   * Once the wallet is surely gone. `unwritten` is what should have begun anew before and could not
   * be stored: it goes into the same write as the notes.
   */
  afterRemoval(
    stored: StoredNow,
    turn: BesideTurn,
    unwritten: Record<string, unknown>
  ): Promise<void>;
  /** After `beforeRemoval`, like `notStored`: the wallet was read again and is still there. */
  notRemoved(stored: StoredNow, turn: BesideTurn): Promise<void>;
  /** Hears why a call after the outcome was not carried out. */
  whenNotDone(cause: unknown): void;
}

async function withLimit<T>(call: (turn: BesideTurn) => Promise<T>): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(new StoredWalletError('silent')), BESIDE_LIMIT_MS);
  const writes = new Array<Promise<unknown>>();
  try {
    return await call({
      limit: limit.signal,
      async note(entries) {
        limit.signal.throwIfAborted();
        const write = chrome.storage.local.set(entries);
        writes.push(write);
        await write;
      },
      notes: async () => (await readStored()).notes,
      all: readAll,
    });
  } finally {
    clearTimeout(timer);
    await Promise.allSettled(writes);
  }
}

/** A call that follows an outcome. It never fails, and answers whether it was carried out. */
async function follows(beside: Beside, call: (turn: BesideTurn) => Promise<void>) {
  try {
    await withLimit(async turn => {
      const timeUp = Promise.withResolvers<never>();
      turn.limit.addEventListener('abort', () => timeUp.reject(new StoredWalletError('silent')));
      await Promise.race([call(turn), timeUp.promise]);
    });
    return true;
  } catch (cause) {
    beside.whenNotDone(cause);
    return false;
  }
}

/**
 * Calls `notStored` or `notRemoved`, when the wallet of `before` is surely still stored. `now` is
 * what is stored, `null` when the step has not read it again. Answers whether that wallet is
 * there and the call was carried out.
 */
async function followsWhenStill(
  before: StoredWallet,
  now: StoredWallet | null,
  beside: Beside,
  call: (turn: BesideTurn) => Promise<void>
) {
  let isStill = false;
  const isDone = await follows(beside, async turn => {
    // A damaged wallet has no name, before and after.
    const { id } = now ?? (await readStored());
    isStill = id === before.id;
    if (isStill) await call(turn);
  });
  return isDone && isStill;
}

interface Removal {
  /** The entries of the local storage that outlive the wallet. */
  keep: readonly string[];
  /** The entries of the browser session that go with the wallet. */
  isOfSession(name: string): boolean;
  /**
   * The entries of the local storage that begin anew: in the step in which the wallet goes,
   * and in the one that stores a new wallet, whatever was written in between.
   */
  fresh(): Record<string, unknown>;
  /** Hears why they could not at a removal. They go with the wallet then. */
  whenNotFresh(cause: unknown): void;
  /**
   * What to remove of the session when it cannot be listed. Without it nothing is removed,
   * neither there nor in the local storage.
   */
  ofUnreadableSession?(): string[];
  /** Hears why entries that count for no wallet any more are still there. */
  whenLeft(cause: unknown): void;
}

/** The entries that go with the stored wallet, its state included. */
async function entriesOf({ keep, isOfSession, ofUnreadableSession }: Removal) {
  try {
    const [local, session] = await Promise.all([
      readAll(),
      chrome.storage.session
        .get(null)
        .then(entries => Object.keys(entries).filter(isOfSession))
        .catch((cause: unknown) => {
          if (ofUnreadableSession) return ofUnreadableSession();
          throw cause;
        }),
    ]);
    return { local: Object.keys(local).filter(name => !keep.includes(name)), session };
  } catch (cause) {
    throw new StoredWalletError('unreadable', { cause });
  }
}

/** In place of a name, for the removal of a wallet that has none. */
export const DAMAGED = Symbol('a damaged wallet');

/**
 * Removes the wallet `which` names, with the rest of the storage; `DAMAGED` is any wallet
 * that is damaged when its turn comes, and no other one. The service worker calls
 * it, so the wallet is gone also when the page that asked is closed. What begins anew is
 * written first, so it is there as soon as the wallet is gone. The rest of the local storage
 * goes in one call: while the wallet is stored, that is too. What is left of
 * the session counts for no other wallet, so the wallet is gone also when that stays.
 */
export function removeStoredWallet(
  which: string | null | typeof DAMAGED,
  removal: Removal,
  beside: Beside
) {
  return inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    const stored = await readStored();
    const isMeant = which === DAMAGED ? isDamaged(stored) : isNamed(stored, which);
    if (!isMeant) throw new StoredWalletError('changed');
    await removeInTurn(stored, removal, { beside, begin, isAtStart: false });
  });
}

interface RemovalTurn {
  beside: Beside;
  begin(): void;
  /** Without a wallet a start only finishes; for a person the rest of the storage goes then too. */
  isAtStart: boolean;
}

/** The steps of a removal, also of one that a start finishes. */
async function removeInTurn(
  stored: StoredNow,
  removal: Removal,
  { beside, begin, isAtStart }: RemovalTurn
) {
  const names = await entriesOf(removal);
  const fresh = removal.fresh();
  async function endUnlock() {
    await chrome.storage.session.remove(names.session).catch(removal.whenLeft);
  }
  function isStillThere(now: StoredWallet | null) {
    return followsWhenStill(stored, now, beside, turn => beside.notRemoved(stored, turn));
  }
  begin();
  let alongside: Record<string, unknown>;
  try {
    alongside = await withLimit(turn => beside.beforeRemoval(stored, turn, endUnlock));
    // It may have taken long, and nothing is removed once the time is over.
    begin();
  } catch (error) {
    if (await isStillThere(null)) throw error;
    // A note that has begun may stand, and the next start finishes the removal then.
    throw new StoredWalletError('unknown', { cause: error });
  }
  if (Object.keys(alongside).length > 0) {
    // `null` reads like no entry, and the entries themselves go below.
    const emptied = Object.fromEntries(names.local.map(name => [name, null]));
    try {
      await chrome.storage.local.set({ ...emptied, ...fresh, ...alongside });
    } catch (cause) {
      await isStillThere(null);
      throw new StoredWalletError('unknown', { cause });
    }
  }
  let unwritten = fresh;
  if (!isAtStart || stored.id !== null) {
    const hasBegunAnew = await chrome.storage.local.set(fresh).then(
      () => true,
      (cause: unknown) => {
        removal.whenNotFresh(cause);
        return false;
      }
    );
    const gone = names.local.filter(name => !hasBegunAnew || !Object.hasOwn(fresh, name));
    if (hasBegunAnew) unwritten = {};
    let now: StoredWallet;
    try {
      await chrome.storage.local.remove(gone);
      now = await readStored();
    } catch (cause) {
      await isStillThere(null);
      throw new StoredWalletError('unknown', { cause });
    }
    if (now.id !== null) {
      await isStillThere(now);
      throw new StoredWalletError('unknown');
    }
  }
  await endUnlock();
  await follows(beside, turn => beside.afterRemoval(stored, turn, unwritten));
}

/** What is in the session. It fails when the session does not answer in time. */
async function readSession(): Promise<Record<string, unknown>> {
  const timeUp = Promise.withResolvers<never>();
  const timer = setTimeout(() => timeUp.reject(new StoredWalletError('silent')), READ_LIMIT_MS);
  try {
    return await Promise.race([chrome.storage.session.get(null), timeUp.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * When a window starts: removes the entries another wallet left empty in the local storage
 * (`replaceStoredWallet`), and those `leftIn` finds in the session for the stored one.
 */
export async function removeLeft(
  leftIn: (session: Record<string, unknown>, walletId: string | null) => string[]
): Promise<void> {
  // A session that does not answer takes no turn from the other windows. What it holds is
  // read again in the turn, together with the wallet it is compared with.
  await readSession();
  await inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    const { id } = await readStored();
    if (id === undefined) return;
    const [local, session] = await Promise.all([readAll(), readSession()]);
    const empty = Object.keys(local).filter(name => local[name] === null);
    const left = leftIn(session, id);
    begin();
    if (left.length > 0) await chrome.storage.session.remove(left);
    if (empty.length > 0) await chrome.storage.local.remove(empty);
  });
}

//
// The start of the window

type StateAtStart =
  | 'reading'
  /** What is stored was read, brought to the layout of today and taken over. */
  | 'loaded'
  /** It was not. The window shows and writes no state until it is loaded again. */
  | 'failed'
  /** It was read, and the wallet in it is damaged. The window shows and writes no state either. */
  | 'damaged';

let start: StateAtStart = 'reading';
const startListeners = new Set<() => void>();

export function stateAtStart() {
  return start;
}

export function subscribeToStart(listener: () => void) {
  startListeners.add(listener);
  return () => void startListeners.delete(listener);
}

/** The start ends once: what is answered afterwards changes nothing. */
export function endStart(as: Exclude<StateAtStart, 'reading'>) {
  if (start !== 'reading') return;
  start = as;
  for (const listener of [...startListeners]) listener();
}

/** Before the window writes a state: one that could not be read is not an empty one. */
function assertLoaded() {
  if (start !== 'loaded') throw new StoredWalletError('unreadable');
}

//
// The window's own wallet

/** The name of the wallet this window shows, null for none, `undefined` while it is not read. */
let own: string | null | undefined;
/**
 * While this window stores a wallet of its own: the name before it. A write from before that
 * step can be told after `own` is the new name, and nobody else writes meanwhile.
 */
let nameBefore: string | null | undefined;
/** Set for good once another wallet is stored, or none any more. */
let old: 'removed' | 'changed' | null = null;
/** Set for good after a change whose outcome is not known, see `forgettingWhenUnknown`. */
let hasLostTrack = false;
/** While this window stores or removes a wallet, its state is not the one that is stored. */
let isChanging = false;
/** The state redux-persist wanted to store meanwhile. */
let heldBack: { root: unknown; beside: Beside } | null = null;
function takeHeldBack() {
  const held = heldBack;
  heldBack = null;
  return held;
}
/** The wallet went while this window asked for that. */
let hasGone = false;
let isFollowing = false;
const listeners = new Set<() => void>();

function becomeOld(is: 'removed' | 'changed') {
  if (old !== null) return;
  old = is;
  for (const listener of [...listeners]) listener();
}

/**
 * The browser tells every window of each write, also one that misses the messages of the
 * others. A window that heard of another wallet once stays old, whatever is stored later.
 */
function follow(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  if (area !== 'local' || !Object.hasOwn(changes, ROOT_KEY) || own === undefined) return;
  const next = idIn(changes[ROOT_KEY].newValue);
  if (next === own || (next !== undefined && next === nameBefore)) return;
  if (next === null && isChanging) {
    hasGone = true;
    return;
  }
  becomeOld(next === null ? 'removed' : 'changed');
}

/** Whether the window still shows another wallet than the stored one, and what became of its own. */
export function oldWindow() {
  return old;
}

export function subscribeToOldWindow(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Whether this window lost its wallet: it was told so, or it cannot say any more which one is
 * stored. It touches nothing beside the wallet from then on. A window that did not read its
 * wallet yet has not lost it, and neither has the service worker, which has none of its own.
 */
export function hasLostWallet() {
  return old !== null || hasLostTrack;
}

/**
 * For what this window has others do to its wallet. `undefined` while it does not know it and
 * also once it lost it; `hasLostWallet` tells these two apart.
 */
export function ownWalletId() {
  return old === null ? own : undefined;
}

function assertShown(stored: StoredNow) {
  if (old !== null) throw new StoredWalletError('changed');
  if (own === undefined || stored.id === undefined || stored.notes === undefined)
    throw new StoredWalletError('unreadable');
  if (stored.id === own) return;
  becomeOld(stored.id === null ? 'removed' : 'changed');
  throw new StoredWalletError('changed');
}

function assertOwn(stored: StoredNow) {
  assertShown(stored);
  if (isGoing(stored)) throw new StoredWalletError('unreadable');
}

/**
 * Before the window signs, or hands out what it signed. Reads outside the lock, so that a
 * storage call that hangs for another window does not hold up a signature; one read of
 * one entry needs no turn. Answers the stored state that belongs to it.
 */
export async function assertOwnWallet(): Promise<unknown> {
  const stored = await readStored();
  assertOwn(stored);
  return stored.root;
}

/** Runs a step that writes something of the window's own wallet, while that one is stored. */
export function whileOwnWallet<T>(step: () => Promise<T>): Promise<T> {
  return inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    assertOwn(await readStored());
    begin();
    return step();
  });
}

/** What a start may do in its turn, before the window opens what is stored. */
export interface StartTurn {
  /** `isNewer`: the state is of a newer version of the wallet. */
  read(): Promise<StoredNow & { isDamaged: boolean; isNewer: boolean }>;
  /** Before a write beside the wallet. It fails once the time is over. */
  begin(): void;
  /** Stores entries beside the wallet, which stays as it is. */
  note(entries: Record<string, unknown>): Promise<void>;
  /** Everything in the local storage. */
  all(): Promise<Record<string, unknown>>;
  /**
   * Finishes the removal that has begun, and deletes the wallet it names when that is still there.
   * It fails when none has begun or another wallet is stored.
   */
  remove(removal: Removal, beside: Beside): Promise<void>;
  /**
   * Stores a wallet that was not removed, with `alongside`, and empties in the same write what
   * another one left. The unlock goes before that; when it cannot, nothing is stored.
   */
  bringBack(
    root: unknown,
    alongside: Record<string, unknown>,
    removal: Removal & { isKept(name: string): boolean }
  ): Promise<void>;
}

/** The turn of a start. The window does not show a wallet yet, and the service worker has none. */
export function startWithStored(step: (turn: StartTurn) => Promise<void>): Promise<void> {
  return inTurnWithin(READ_LIMIT_MS, begin =>
    step({
      async read() {
        const stored = await readStored();
        const { root } = stored;
        const version = isRecord(root) && isRecord(root._persist) ? root._persist.version : null;
        const isNewer = typeof version === 'number' && version > STATE_VERSION;
        return { ...stored, isDamaged: isDamaged(stored), isNewer };
      },
      begin,
      async note(entries) {
        begin();
        await chrome.storage.local.set(entries);
      },
      all: readAll,
      async remove(removal, beside) {
        const stored = await readStored();
        const begun = stored.notes?.begun ?? null;
        // Nobody clicks for this deletion, so it asks again whose removal has begun.
        const isBegun = begun !== null && (stored.id === null || stored.id === begun);
        if (!isBegun) throw new StoredWalletError('changed');
        await removeInTurn(stored, removal, { beside, begin, isAtStart: true });
      },
      async bringBack(root, alongside, removal) {
        const names = await entriesOf(removal);
        const left = names.local.filter(name => !removal.isKept(name));
        begin();
        await chrome.storage.session.remove(names.session);
        // It may have taken long, and nothing is stored once the time is over.
        begin();
        await chrome.storage.local.set({
          ...Object.fromEntries(left.map(name => [name, null])),
          ...removal.fresh(),
          ...alongside,
          [ROOT_KEY]: root,
        });
        if (!isNamed(await readStored(), walletIdOf(root))) throw new StoredWalletError('unknown');
      },
    })
  );
}

/**
 * Runs the step that unlocks the window's own wallet. The person has just given its password, so a
 * removal that has begun and is not finished is taken back first; when that cannot be
 * stored, nothing is unlocked.
 */
export function whileUnlocking<T>(step: () => Promise<T>): Promise<T> {
  return inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    const stored = await readStored();
    assertShown(stored);
    begin();
    if (isGoing(stored)) {
      const notes = { ...stored.notes, begun: null };
      await chrome.storage.local.set({ [WALLET_NOTES_KEY]: notes });
      assertOwn(await readStored());
      begin();
    }
    return step();
  });
}

/** Opens the stored wallet in this window: the state, and the name of its wallet, in one read. */
export async function openStoredWallet(): Promise<unknown> {
  if (!isFollowing) {
    chrome.storage.onChanged.addListener(follow);
    isFollowing = true;
  }
  return inTurnWithin(READ_LIMIT_MS, async begin => {
    const stored = await readStored();
    if (stored.notes === undefined) throw new StoredWalletError('unreadable');
    if (isDamaged(stored)) throw new DamagedWalletError();
    const { root, id } = stored;
    if (id === undefined) throw new StoredWalletError('unreadable');
    // The start of the window ended meanwhile, so this answer comes too late.
    begin();
    // Another read of this window had its turn before.
    if (own === undefined) own = id;
    return root;
  });
}

/** What is stored now, for a page that is about to make or restore a wallet. */
export function lookAtStoredWallet(): Promise<{ root: unknown; id: string | null }> {
  return inTurnWithin(READ_LIMIT_MS, async () => {
    const { root, id } = await readStored();
    if (id === undefined) throw new StoredWalletError('unreadable');
    return { root, id };
  });
}

/**
 * Stores the state of this window. The first wallet of a window without one becomes its own
 * in the same step. The state is never one without a wallet over one with a wallet: a wallet
 * goes only by its removal, and another one comes only by `replaceStoredWallet`.
 */
export async function writeOwnState(root: unknown, beside: Beside): Promise<void> {
  assertLoaded();
  if (isChanging) {
    heldBack = { root, beside };
    return;
  }
  await inTurn(async () => {
    const stored = await readStored();
    if (isChanging) {
      heldBack = { root, beside };
      return;
    }
    assertOwn(stored);
    const id = idIn(root);
    if (id === undefined || (id === null && own !== null))
      throw new StoredWalletError('unreadable');
    if (id === own) {
      await chrome.storage.local.set({ [ROOT_KEY]: root });
      return;
    }
    if (own !== null) throw new StoredWalletError('changed');
    const next = { root, id, isSameWallet: false };
    try {
      const alongside = await withLimit(turn => beside.beforeStoring(next, stored, turn));
      nameBefore = own;
      own = id;
      await chrome.storage.local.set({ ...alongside, [ROOT_KEY]: root });
    } catch (error) {
      own = null;
      nameBefore = undefined;
      await followsWhenStill(stored, null, beside, turn => beside.notStored(next, stored, turn));
      throw error;
    }
    nameBefore = undefined;
    await follows(beside, turn => beside.afterStoring(next, stored, turn));
  });
}

/** One change of the wallet at a time; the state is held back meanwhile, see `heldBack`. */
async function changing<T>(change: () => Promise<T>): Promise<T> {
  if (isChanging) throw new StoredWalletError('silent');
  isChanging = true;
  hasGone = false;
  heldBack = null;
  let isDone = false;
  try {
    const result = await change();
    isDone = true;
    return result;
  } finally {
    isChanging = false;
    const held = takeHeldBack();
    if (!isDone && held !== null && own !== undefined && old === null) {
      // Its caller is told of the change that failed, and this is the state as it was.
      writeOwnState(held.root, held.beside).catch(() => undefined);
    }
  }
}

interface NewOwn {
  /** What is stored now. */
  stored: StoredNow;
  /** As in `createStoredWallet`. */
  beforeWrite(): void;
  /** The other entries that are written in the same step. */
  entries(): Record<string, unknown>;
  isSameWallet: boolean;
  beside: Beside;
}

/**
 * Stores the state with a new wallet, which is the window's own from the same step on, and
 * reads it back.
 */
async function storeNewOwn(
  root: unknown,
  { stored, beforeWrite, entries, isSameWallet, beside }: NewOwn,
  begin: () => void,
  assertInTime: () => void
) {
  const id = idIn(root);
  const before = own;
  // Without a name of its own nobody could tell it from the one before.
  if (!id || id === before) throw new StoredWalletError('unreadable');
  const next = { root, id, isSameWallet };
  function isStillBefore(now: StoredWallet | null) {
    return followsWhenStill(stored, now, beside, turn => beside.notStored(next, stored, turn));
  }
  assertInTime();
  // Asked here too, so that nothing beside the wallet changes for a page that was left.
  beforeWrite();
  let written: Record<string, unknown>;
  try {
    const alongside = await withLimit(turn => beside.beforeStoring(next, stored, turn));
    // It may have taken long, and nothing is stored once the time is over.
    begin();
    beforeWrite();
    written = { ...entries(), ...alongside, [ROOT_KEY]: root };
  } catch (error) {
    await isStillBefore(null);
    throw error;
  }
  nameBefore = before;
  own = id;
  let failure: unknown = null;
  try {
    await chrome.storage.local.set(written);
  } catch (error) {
    failure = error;
  }
  let now: StoredWallet;
  try {
    now = await readStored();
  } catch (cause) {
    throw new StoredWalletError('unknown', { cause });
  } finally {
    nameBefore = undefined;
  }
  if (now.id === id) {
    await follows(beside, turn => beside.afterStoring(next, stored, turn));
    return;
  }
  if (own === id) own = before;
  await isStillBefore(now);
  throw new StoredWalletError(now.id === before ? 'silent' : 'unknown', { cause: failure });
}

/** After an outcome that is not known the window writes nothing any more. */
async function forgettingWhenUnknown<T>(step: () => Promise<T>) {
  try {
    return await step();
  } catch (error) {
    if (error instanceof StoredWalletError && error.refusal === 'unknown') {
      own = undefined;
      hasLostTrack = true;
    }
    throw error;
  }
}

/**
 * Stores a new or restored wallet. A stored one is never replaced. `beforeWrite` runs in the
 * step that writes, before anything changes and again directly before the write; when it throws
 * nothing is written. `fresh` begins anew in that step.
 */
export function createStoredWallet(
  root: unknown,
  beforeWrite: () => void,
  fresh: Removal['fresh'],
  beside: Beside
): Promise<void> {
  return changing(() =>
    forgettingWhenUnknown(() =>
      inTurnWithin(CHANGE_LIMIT_MS, async (begin, assertInTime) => {
        assertLoaded();
        const stored = await readStored();
        assertOwn(stored);
        // The window shows none and what is stored is its own: it could not read it.
        if (holdsWallet(stored.root)) throw new StoredWalletError('unreadable');
        const change = { stored, beforeWrite, entries: fresh, isSameWallet: false, beside };
        await storeNewOwn(root, change, begin, assertInTime);
      })
    )
  );
}

interface Replacement {
  /** The name of the wallet that goes, as the person was shown it. */
  replacedId: string;
  /** What else is stored of the wallet that goes, `null` when the same one stays. */
  other: Removal | null;
  /** As in `createStoredWallet`. */
  beforeWrite(): void;
  beside: Beside;
}

/**
 * Stores a wallet in place of the window's own, in one step; it is there whole or not at all.
 * The same step empties what the other one had in the local storage. The session has no step
 * in common with it: what is there counts by the name of its wallet (`goes-with-wallet.ts`).
 * So nothing of the other wallet counts for this one, also when the entries stay.
 */
export function replaceStoredWallet(
  root: unknown,
  { replacedId, other, beforeWrite, beside }: Replacement
): Promise<void> {
  return changing(async () => {
    const left = await forgettingWhenUnknown(() =>
      inTurnWithin(CHANGE_LIMIT_MS, async (begin, assertInTime) => {
        assertLoaded();
        const stored = await readStored();
        assertOwn(stored);
        if (stored.id !== replacedId) throw new StoredWalletError('changed');
        const keep = [ROOT_KEY, ...(other?.keep ?? [])];
        const entries = other === null ? null : await entriesOf({ ...other, keep });
        // `null` reads like no entry.
        const emptied = Object.fromEntries((entries?.local ?? []).map(name => [name, null]));
        await storeNewOwn(
          root,
          {
            stored,
            beforeWrite,
            entries: () => ({ ...emptied, ...other?.fresh() }),
            isSameWallet: other === null,
            beside,
          },
          begin,
          assertInTime
        );
        return entries;
      })
    );
    if (other === null || left === null) return;
    await inTurnWithin(CHANGE_LIMIT_MS, async begin => {
      begin();
      await chrome.storage.session.remove(left.session);
      // Not what the new wallet stored under such a name meanwhile.
      const rest = await chrome.storage.local.get(left.local);
      await chrome.storage.local.remove(left.local.filter(name => rest[name] === null));
    }).catch(other.whenLeft);
  });
}

/**
 * Has the window's own wallet removed by `ask`, which names it to the service worker. The
 * window shows none only once the worker answered that it is gone, or the storage says so.
 */
export function removeOwnWallet(ask: (id: string | null) => Promise<void>): Promise<void> {
  return changing(async () => {
    if (old !== null) throw new StoredWalletError('changed');
    if (own === undefined) throw new StoredWalletError('unreadable');
    try {
      await ask(own);
    } catch (error) {
      if (!hasGone) {
        if (error instanceof StoredWalletError && error.refusal === 'changed') becomeOld('changed');
        throw error;
      }
    }
    own = null;
  });
}
