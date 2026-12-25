/**
 * The one place that writes the stored wallet. A window writes only the wallet it was
 * opened with: each stored wallet has a random id beside it, and every step here reads
 * the id again and compares it before it writes.
 *
 * Every step runs whole inside one Web Lock, for all windows and the service worker
 * together. Inside it only the browser's storage is called: no message, no network and
 * no other lock, and nobody who holds another lock asks for this one. A call of the
 * storage that never answers keeps the lock, because a write that lands after a release
 * would no longer be one step with its comparison.
 */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

/** The state redux-persist stores (`persistConfig`). */
const ROOT_KEY = 'persist:root';
export const WALLET_ID_KEY = 'cat21:wallet-generation';
const LOCK_NAME = 'cat21-stored-wallet';

/** How long a window waits for what is stored. Its start has no other limit, see `state-at-start.ts`. */
export const READ_LIMIT_MS = 4_000;
/**
 * How long a person waits for a wallet to be stored or removed: "about the limit for
 * keeping the user's attention focused on the dialogue",
 * https://www.nngroup.com/articles/response-times-3-important-limits/
 */
export const CHANGE_LIMIT_MS = 10_000;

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

interface StoredWallet {
  root: unknown;
  /** `undefined` for one that is no text. */
  id: string | null | undefined;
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

/** The encrypted Secret Keys and their salts, wherever a layout keeps them. */
function secretsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(secretsIn);
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([name, entry]) =>
    (name === 'encryptedSecretKey' || name === 'salt') && typeof entry === 'string'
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
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(secretsOf(stored)))));
}

function secretsOf(stored: unknown) {
  const root = fromText(stored);
  const slices = isRecord(root) ? walletSlices.map(name => fromText(root[name])) : [];
  return secretsIn(slices).sort();
}

/** Whether both hold the same Secret Key as it was stored once. Nobody can say so of a Ledger. */
function isSurelySameWallet(one: unknown, other: unknown) {
  return secretsOf(one).length > 0 && walletIdOf(one) === walletIdOf(other);
}

async function readStored(): Promise<StoredWallet> {
  let stored: Record<string, unknown>;
  try {
    stored = await chrome.storage.local.get([ROOT_KEY, WALLET_ID_KEY]);
  } catch (cause) {
    throw new StoredWalletError('unreadable', { cause });
  }
  const id = stored[WALLET_ID_KEY];
  const root = stored[ROOT_KEY];
  if (id === undefined) return { root, id: null };
  return { root, id: typeof id === 'string' && id !== '' ? id : undefined };
}

function isStoredAs(stored: StoredWallet, id: string | null) {
  if (stored.id !== id) return false;
  // A wallet that nobody gave an id yet is not "no wallet".
  return id !== null || !holdsWallet(stored.root);
}

async function inTurn<T>(step: () => Promise<T>): Promise<T> {
  return await navigator.locks.request(LOCK_NAME, step);
}

/**
 * Ends after `limitMs`, also while it waits for its turn. A step that ran out of time
 * writes nothing later: it says with `begin` that a write comes, and that fails then.
 */
async function inTurnWithin<T>(limitMs: number, step: (begin: () => void) => Promise<T>) {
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
        });
      }),
      timeUp.promise,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The id of the stored wallet, for the service worker; null without one or when it is no text. */
export async function storedWalletId(): Promise<string | null> {
  return (await readStored()).id ?? null;
}

/** Runs a step that writes something of the wallet `id` names, while that wallet is stored. */
export function whileWalletIs<T>(id: string | null, step: () => Promise<T>): Promise<T> {
  return inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    if (!isStoredAs(await readStored(), id)) throw new StoredWalletError('changed');
    begin();
    return step();
  });
}

interface Removal {
  /** The entries of the local storage that outlive the wallet. */
  keep: readonly string[];
  /** The entries of the browser session that go with the wallet. */
  isOfSession(name: string): boolean;
  /**
   * What to remove of the session when it cannot be listed. Without it nothing is removed,
   * neither there nor in the local storage.
   */
  ofUnreadableSession?(): string[];
  /** Hears why entries that count for no wallet any more are still there. */
  whenLeft(cause: unknown): void;
}

/** The entries that go with the stored wallet, those of its state and its id included. */
async function entriesOf({ keep, isOfSession, ofUnreadableSession }: Removal) {
  try {
    const [local, session] = await Promise.all([
      chrome.storage.local.get(null),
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

/**
 * Removes the wallet `id` names, with the rest of the storage. The service worker calls
 * it, so the wallet is gone also when the page that asked is closed. The local storage goes
 * first, in one call: while the wallet is stored, all that belongs to it is. What is left of
 * the session counts for no other wallet, so the wallet is gone also when that stays.
 */
export function removeStoredWallet(id: string | null, removal: Removal) {
  return inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    if (!isStoredAs(await readStored(), id)) throw new StoredWalletError('changed');
    const names = await entriesOf(removal);
    begin();
    let now: StoredWallet;
    try {
      await chrome.storage.local.remove(names.local);
      now = await readStored();
    } catch (cause) {
      throw new StoredWalletError('unknown', { cause });
    }
    if (!isStoredAs(now, null)) throw new StoredWalletError('unknown');
    await chrome.storage.session.remove(names.session).catch(removal.whenLeft);
  });
}

/**
 * When a window starts: removes the entries another wallet left empty in the local storage
 * (`replaceStoredWallet`), and those `leftIn` finds in the session for the stored one.
 */
export function removeLeft(
  leftIn: (session: Record<string, unknown>, walletId: string | null) => string[]
): Promise<void> {
  return inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    const { id } = await readStored();
    if (id === undefined) return;
    const [local, session] = await Promise.all([
      chrome.storage.local.get(null),
      chrome.storage.session.get(null),
    ]);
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
  | 'failed';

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

/** The id of the wallet this window shows, null for none, `undefined` while it is not read. */
let own: string | null | undefined;
/**
 * The id this window made for a wallet that is stored without one, while the storage did not
 * take it. The wallet is shown, `own` stays `undefined`, and so nothing is signed, sent or
 * written. Each of these steps tries to store the id first (`storeMissingId`).
 */
let missingId: string | null = null;
/** The state this window read then: another window of the same wallet may give it an id first. */
let rootWithoutId: unknown;
const missingIdListeners = new Set<() => void>();
let whenIdStored: (() => Promise<void>) | null = null;
/** Set for good once another wallet is stored, or none any more. */
let old: 'removed' | 'changed' | null = null;
/** Set for good after a change whose outcome is not known, see `forgettingWhenUnknown`. */
let hasLostTrack = false;
/** While this window stores or removes a wallet, its state is not the one that is stored. */
let isChanging = false;
/** The state redux-persist wanted to store meanwhile. */
let heldBack: { root: unknown } | null = null;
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
  // An id of its own helps it no more, and a restarted browser shows the stored wallet.
  setMissingId(null);
  for (const listener of [...listeners]) listener();
}

/** The browser tells every window, also one that misses the messages of the others. */
function follow(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  if (area !== 'local' || !Object.hasOwn(changes, WALLET_ID_KEY)) return;
  const known = missingId ?? own;
  if (known === undefined) return;
  const next: unknown = changes[WALLET_ID_KEY].newValue;
  if (next === (known ?? undefined)) return;
  // Another window gave the same wallet its id; the next step here takes it over.
  if (missingId !== null && next !== undefined) {
    const root = changes[ROOT_KEY];
    if (root === undefined || isSurelySameWallet(rootWithoutId, root.newValue)) return;
  }
  if (next === undefined && isChanging) {
    hasGone = true;
    return;
  }
  becomeOld(next === undefined ? 'removed' : 'changed');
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

/** Whether this window shows a wallet whose id the storage does not take, see `missingId`. */
export function isWithoutStoredId() {
  return missingId !== null;
}

export function subscribeToStoredId(listener: () => void) {
  missingIdListeners.add(listener);
  return () => {
    missingIdListeners.delete(listener);
  };
}

/** What this window holds back while the id is missing, stored right after it. */
export function onceIdIsStored(step: () => Promise<void>) {
  whenIdStored = step;
}

function setMissingId(id: string | null) {
  if (id === missingId) return;
  missingId = id;
  for (const listener of missingIdListeners) listener();
}

/** Before each step that needs the id. Rejects while the storage does not take it. */
export async function storeMissingId(): Promise<void> {
  if (missingId === null) return;
  const hasStored = await inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    const stored = await readStored();
    // Another step of this window had its turn before, or it was told that the wallet went.
    if (missingId === null || old !== null) return false;
    if (stored.id === null && holdsWallet(stored.root)) {
      begin();
      try {
        await chrome.storage.local.set({ [WALLET_ID_KEY]: missingId });
      } catch (cause) {
        throw new StoredWalletError('silent', { cause });
      }
    } else if (stored.id !== missingId) {
      if (stored.id === undefined) throw new StoredWalletError('unreadable');
      if (stored.id === null || !isSurelySameWallet(rootWithoutId, stored.root)) {
        becomeOld(stored.id === null ? 'removed' : 'changed');
        return false;
      }
    }
    own = stored.id ?? missingId;
    setMissingId(null);
    return true;
  });
  if (hasStored) await whenIdStored?.();
}

function assertOwn(stored: StoredWallet) {
  if (old !== null) throw new StoredWalletError('changed');
  if (own === undefined || stored.id === undefined) throw new StoredWalletError('unreadable');
  if (isStoredAs(stored, own)) return;
  becomeOld(stored.id === null && !holdsWallet(stored.root) ? 'removed' : 'changed');
  throw new StoredWalletError('changed');
}

/**
 * Before the window signs, or hands out what it signed. Reads outside the lock, so that a
 * storage call that hangs for another window does not hold up a signature; one read of
 * one entry needs no turn. Answers the stored state that belongs to it.
 */
export async function assertOwnWallet(): Promise<unknown> {
  await storeMissingId();
  const stored = await readStored();
  assertOwn(stored);
  return stored.root;
}

/** Runs a step that writes something of the window's own wallet, while that one is stored. */
export async function whileOwnWallet<T>(step: () => Promise<T>): Promise<T> {
  await storeMissingId();
  return inTurnWithin(CHANGE_LIMIT_MS, async begin => {
    assertOwn(await readStored());
    begin();
    return step();
  });
}

/**
 * Opens the stored wallet in this window: the state, and the id it belongs to, in one read.
 * A wallet without an id gets one, and its state is not written. When the storage does not
 * take the id, the wallet is opened all the same, see `missingId`.
 */
export async function openStoredWallet(): Promise<unknown> {
  if (!isFollowing) {
    chrome.storage.onChanged.addListener(follow);
    isFollowing = true;
  }
  const found: { made: string | null; root: unknown } = { made: null, root: undefined };
  try {
    return await inTurnWithin(READ_LIMIT_MS, async begin => {
      const { root, id } = await readStored();
      if (id === undefined) throw new StoredWalletError('unreadable');
      let next = id;
      if (id === null && holdsWallet(root)) {
        begin();
        next = missingId ?? crypto.randomUUID();
        Object.assign(found, { made: next, root });
        await chrome.storage.local.set({ [WALLET_ID_KEY]: next });
      }
      // The start of the window ended meanwhile, so this answer comes too late.
      begin();
      // Another read of this window had its turn before.
      if (own === undefined) own = next;
      setMissingId(null);
      return root;
    });
  } catch (error) {
    if (found.made === null || own !== undefined) throw error;
    rootWithoutId = found.root;
    setMissingId(found.made);
    return found.root;
  }
}

/** What is stored now, for a page that is about to make or restore a wallet. */
export async function lookAtStoredWallet(): Promise<{ root: unknown; id: string | null }> {
  await storeMissingId();
  return inTurnWithin(READ_LIMIT_MS, async () => {
    const { root, id } = await readStored();
    if (id === undefined) throw new StoredWalletError('unreadable');
    return { root, id };
  });
}

/**
 * Stores the state of this window. The first wallet of a window without one gets its id in
 * the same step. The state is never one without a wallet over one with a wallet: a wallet
 * goes only by its removal.
 */
export async function writeOwnState(root: unknown): Promise<void> {
  assertLoaded();
  if (missingId !== null) await storeMissingId();
  if (isChanging) {
    heldBack = { root };
    return;
  }
  await inTurn(async () => {
    const stored = await readStored();
    if (isChanging) {
      heldBack = { root };
      return;
    }
    assertOwn(stored);
    if (holdsWallet(stored.root) && !holdsWallet(root)) throw new StoredWalletError('unreadable');
    if (own !== null || !holdsWallet(root)) {
      await chrome.storage.local.set({ [ROOT_KEY]: root });
      return;
    }
    const id = crypto.randomUUID();
    own = id;
    try {
      await chrome.storage.local.set({ [ROOT_KEY]: root, [WALLET_ID_KEY]: id });
    } catch (error) {
      own = null;
      throw error;
    }
  });
}

/** One change of the wallet at a time; the state is held back meanwhile, see `heldBack`. */
async function changing<T>(change: () => Promise<T>): Promise<T> {
  if (missingId !== null) await storeMissingId();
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
      writeOwnState(held.root).catch(() => undefined);
    }
  }
}

/**
 * Stores the state with a wallet under a new id, and reads it back. The entries `emptied`
 * names lose what is in them in the same step: `null` reads like no entry.
 */
async function storeUnderNewId(root: unknown, emptied: string[], begin: () => void) {
  const id = crypto.randomUUID();
  const before = own;
  begin();
  own = id;
  let failure: unknown = null;
  const empty = Object.fromEntries(emptied.map(name => [name, null]));
  try {
    await chrome.storage.local.set({ ...empty, [ROOT_KEY]: root, [WALLET_ID_KEY]: id });
  } catch (error) {
    failure = error;
  }
  let now: StoredWallet;
  try {
    now = await readStored();
  } catch (cause) {
    throw new StoredWalletError('unknown', { cause });
  }
  if (now.id === id && holdsWallet(now.root)) return;
  if (own === id) own = before;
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
 * step that writes, directly before it; when it throws nothing is written.
 */
export function createStoredWallet(root: unknown, beforeWrite: () => void): Promise<void> {
  return changing(() =>
    forgettingWhenUnknown(() =>
      inTurnWithin(CHANGE_LIMIT_MS, async begin => {
        assertLoaded();
        const stored = await readStored();
        assertOwn(stored);
        // The window shows none and what is stored is its own: it could not read it.
        if (holdsWallet(stored.root)) throw new StoredWalletError('unreadable');
        beforeWrite();
        await storeUnderNewId(root, [], begin);
      })
    )
  );
}

interface Replacement {
  /** The id of the wallet that goes, as the person was shown it. */
  replacedId: string;
  /** What else is stored of the wallet that goes, `null` when the same one stays. */
  other: Removal | null;
  /** As in `createStoredWallet`. */
  beforeWrite(): void;
}

/**
 * Stores a wallet in place of the window's own, in one step; it is there whole or not at all.
 * The same step empties what the other one had in the local storage. The session has no step
 * in common with it: what is there counts by the id of its wallet (`goes-with-wallet.ts`).
 * So nothing of the other wallet counts for this one, also when the entries stay.
 */
export function replaceStoredWallet(
  root: unknown,
  { replacedId, other, beforeWrite }: Replacement
): Promise<void> {
  return changing(async () => {
    const left = await forgettingWhenUnknown(() =>
      inTurnWithin(CHANGE_LIMIT_MS, async begin => {
        assertLoaded();
        const stored = await readStored();
        assertOwn(stored);
        if (stored.id !== replacedId) throw new StoredWalletError('changed');
        const keep = [ROOT_KEY, WALLET_ID_KEY, ...(other?.keep ?? [])];
        const entries = other === null ? null : await entriesOf({ ...other, keep });
        beforeWrite();
        await storeUnderNewId(root, entries?.local ?? [], begin);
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
