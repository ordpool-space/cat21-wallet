/**
 * The one place that writes and removes the stored wallet. A stored wallet stays until the
 * person removes it, or until the wallet that takes its place is stored whole.
 *
 * Every step reads what is stored and compares it before it writes, all inside one Web Lock
 * for all windows and the service worker together. Inside it only the browser's storage is
 * called. The browser frees the lock of a window that closes, and one `set` is written
 * whole or not at all.
 */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

/** The state redux-persist stores (`persistConfig`). */
const ROOT_KEY = 'persist:root';
const LOCK_NAME = 'cat21-stored-wallet';

type WalletRefusal =
  /** Another wallet is stored than the one the step is for, or none any more. */
  | 'changed'
  /** What is stored cannot be read, so nothing is known about it. */
  | 'unreadable'
  /** The storage did not take the write, and what was stored still is. */
  | 'silent'
  /** It is not known whether the write landed. */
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
  const root = fromText(stored);
  const slices = isRecord(root) ? walletSlices.map(name => fromText(root[name])) : [];
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(secretsIn(slices).sort()))));
}

async function readRoot(): Promise<unknown> {
  try {
    return (await chrome.storage.local.get(ROOT_KEY))[ROOT_KEY];
  } catch (cause) {
    throw new StoredWalletError('unreadable', { cause });
  }
}

async function inTurn<T>(step: () => Promise<T>): Promise<T> {
  return await navigator.locks.request(LOCK_NAME, step);
}

/** What is stored now, for a page that is about to make or restore a wallet. */
export function lookAtStoredWallet(): Promise<{ root: unknown; id: string | null }> {
  return inTurn(async () => {
    const root = await readRoot();
    return { root, id: walletIdOf(root) };
  });
}

/** Whether the state this window read or wrote last held a wallet. */
let hadWallet = false;

/** The state this window starts with. */
export async function readOwnState(): Promise<unknown> {
  const root = await readRoot();
  hadWallet = holdsWallet(root);
  return root;
}

/**
 * Stores the state of this window, with the wallet that is stored already. Another one is
 * stored by `createStoredWallet` and `replaceStoredWallet` alone, and a wallet that was
 * removed is not brought back by a window that still shows it.
 */
export function writeOwnState(root: unknown): Promise<void> {
  return inTurn(async () => {
    const stored = await readRoot();
    const isOther = holdsWallet(stored)
      ? walletIdOf(root) !== walletIdOf(stored)
      : hadWallet && holdsWallet(root);
    if (isOther) throw new StoredWalletError('changed');
    await chrome.storage.local.set({ [ROOT_KEY]: root });
    hadWallet = holdsWallet(root);
  });
}

/** Stores the state and reads it back. */
async function store(root: unknown, before: string | null) {
  let cause: unknown = null;
  try {
    await chrome.storage.local.set({ [ROOT_KEY]: root });
  } catch (error) {
    cause = error;
  }
  const now = await readRoot().then(walletIdOf, () => undefined);
  if (now !== walletIdOf(root)) {
    throw new StoredWalletError(now === before ? 'silent' : 'unknown', { cause });
  }
  hadWallet = true;
}

/**
 * Stores a new or restored wallet where none is stored. `beforeWrite` runs in the step that
 * writes, directly before it; when it throws nothing is written.
 */
export function createStoredWallet(root: unknown, beforeWrite: () => void): Promise<void> {
  return inTurn(async () => {
    if (holdsWallet(await readRoot())) throw new StoredWalletError('changed');
    beforeWrite();
    await store(root, null);
  });
}

interface Replacement {
  /** The wallet that goes, as the person was shown it. */
  replacedId: string;
  /** As in `createStoredWallet`. */
  beforeWrite(): void;
}

/** Stores a wallet in place of the one the person was asked about, in one write. */
export function replaceStoredWallet(
  root: unknown,
  { replacedId, beforeWrite }: Replacement
): Promise<void> {
  return inTurn(async () => {
    if (walletIdOf(await readRoot()) !== replacedId) throw new StoredWalletError('changed');
    beforeWrite();
    await store(root, replacedId);
  });
}

interface Removal {
  /** The entries of the local storage that outlive the wallet. */
  keep: readonly string[];
  /** The entries of the browser session that go with the wallet. */
  session: readonly string[];
}

/**
 * Removes the wallet `id` names, with the rest of the local storage. The service worker calls
 * it, so the wallet is gone also when the page that asked is closed. Where none is stored
 * any more, only the rest goes.
 */
export function removeStoredWallet(id: string | null, { keep, session }: Removal): Promise<void> {
  return inTurn(async () => {
    const stored = walletIdOf(await readRoot());
    if (stored !== null && stored !== id) throw new StoredWalletError('changed');
    try {
      await Promise.all([
        chrome.storage.local.remove([ROOT_KEY]),
        chrome.storage.session.remove([...session]),
      ]);
      const rest = Object.keys(await chrome.storage.local.get(null));
      await chrome.storage.local.remove(rest.filter(name => !keep.includes(name)));
    } catch (cause) {
      throw new StoredWalletError('unknown', { cause });
    }
  });
}
