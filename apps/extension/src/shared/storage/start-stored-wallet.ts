/**
 * The start of a window, before it opens the stored wallet, and of the service worker: compares
 * the stored wallet with its second copy (`compareAtStart`) and does what follows, in one turn
 * of the lock.
 *
 * It answers what the window has to say (`start-outcome.ts`). A start that stops writes nothing in
 * either place, the window opens no wallet (`storage-driver.ts`), and the service worker signs with
 * none. `openStoredWallet` says next whether what is stored can be read at all.
 *
 * Beside a wallet that opens it makes the copy of that wallet. What else the copy holds is put
 * aside before, unless a list names it; when it cannot be put aside, it stays there. A copy with
 * something of another wallet beside its own one is put aside too before that one comes back.
 *
 * Nothing of it happens before the switch (`second-copy-switch.ts`).
 */
import { isDeepEqual } from 'remeda';

import { logger } from '@shared/logger';

import { besideAtStart } from './beside-stored-wallet';
import { compareAtStart, listOf } from './compare-stored-wallet';
import { type FoundCopy, emptyCopy, makeCopy, readCopy } from './copy-place';
import { goesWithRemoval, goesWithWallet, unlockedSession } from './goes-with-wallet';
import { asideOf, isPutAside } from './put-aside';
import { hasSecondCopy } from './second-copy-switch';
import { type StartOutcome, nothingToSay } from './start-outcome';
import { copiedWalletOf } from './wallet-copy';
import {
  CAME_BACK_KEY,
  WALLET_NOTES_KEY,
  type WalletNotes,
  noNotes,
  withGone,
} from './wallet-notes';
import {
  BESIDE_LIMIT_MS,
  STATE_VERSION,
  type StartTurn,
  StoredWalletError,
  ledgerId,
  startWithStored,
  storedWalletId,
  walletIdOf,
} from './wallet-of-window';
import { piecesIn, walletPartsOf } from './wallet-pieces';

type Places = Parameters<typeof compareAtStart>[0];
type CopiedWallet = NonNullable<FoundCopy['wallet']>;

function storedPlace({
  root,
  id,
  notes,
  isDamaged,
  isNewer,
}: Awaited<ReturnType<StartTurn['read']>>): Places['stored'] {
  if (notes === undefined) return { is: 'unreadable' };
  if (isDamaged) return { is: 'damaged', notes };
  if (id === undefined) return { is: 'unreadable' };
  if (id === null) return { is: 'none', notes };
  if (id === ledgerId) return { is: 'ledger', isNewer, notes };
  return { is: 'wallet', id, pieces: piecesIn(walletPartsOf(root)), isNewer, notes };
}

/** The state a wallet of the copy is stored in again: like a new one, with its first account. */
function stateOf({ salt, keys }: CopiedWallet) {
  const ids = keys.map(({ id }) => id);
  function each<T>(entry: (id: string, index: number) => T) {
    return Object.fromEntries(ids.map((id, index) => [id, entry(id, index)]));
  }
  return {
    active: { account: { fingerprint: ids[0], accountIndex: 0 } },
    chains: { stx: each(() => ({ highestAccountIndex: 0, currentAccountStacksDescriptor: '' })) },
    softwareKeys: {
      ids,
      entities: Object.fromEntries(keys.map(key => [key.id, { type: 'software', ...key }])),
      ...(salt === undefined ? {} : { salt }),
    },
    wallets: {
      ids,
      entities: each((fingerprint, index) => ({
        fingerprint,
        type: 'software',
        createdOn: null,
        name: `Wallet ${index + 1}`,
      })),
    },
    _persist: { version: STATE_VERSION, rehydrated: true },
  };
}

function putAside(content: unknown) {
  const { name, entry } = asideOf(content);
  return { [name]: entry };
}

/** Answers whether `content` is surely kept: it was read back and is the same. */
async function isKeptAside(turn: StartTurn, content: unknown) {
  try {
    const { name, entry } = asideOf(content);
    if (isDeepEqual((await turn.all())[name], entry)) return true;
    await turn.note(putAside(content));
    return isDeepEqual((await turn.all())[name], entry);
  } catch (error) {
    logger.error('What the copy holds was not put aside', { error: kindOf(error) });
    return false;
  }
}

interface Opened {
  root: unknown;
  isLedger: boolean;
  /** As they are stored, with the whole list. */
  notes: WalletNotes;
  copy: FoundCopy;
  isPutAsideFirst: boolean;
}

/**
 * Brings the copy up to date beside a wallet that opens. It ends early when a step is not surely
 * done: the wallet opens all the same, and the next start begins here again. Answers whether the
 * wallet is left beside a copy nobody could read.
 */
async function matchCopy(
  turn: StartTurn,
  { root, isLedger, notes, copy: { place, content }, isPutAsideFirst }: Opened,
  until: AbortSignal
) {
  const isUnread = !isLedger && !('gone' in place);
  if (!('gone' in place) && !isPutAsideFirst) return isUnread;
  // A state of an older layout gets its copy once it is stored in the one of today.
  if (!isLedger && copiedWalletOf(root) === null) return isUnread;
  if (isPutAsideFirst && !(await isKeptAside(turn, content))) return isUnread;
  const listed = 'gone' in place ? place.gone : [];
  const isListShort = notes.gone.some(name => !listed.includes(name));
  const isOwnThere = isLedger
    ? place.is === 'none'
    : place.is === 'wallet' && place.id === walletIdOf(root);
  if (!isOwnThere || isListShort) {
    turn.begin();
    const isDone = isLedger
      ? await emptyCopy(place, notes.gone, until)
      : await makeCopy(root, { copy: place, gone: notes.gone, until });
    if (!isDone) return false;
  }
  if (notes.isBesideUnknownCopy)
    await turn.note({ [WALLET_NOTES_KEY]: { ...notes, isBesideUnknownCopy: false } });
  return false;
}

/**
 * What follows from the two places. A copy with something of another wallet beside its own one is
 * put aside before that one comes back. When that fails, it cannot come back at this start.
 */
async function verdictOf(turn: StartTurn, stored: Places['stored'], copy: FoundCopy) {
  const verdict = compareAtStart({ stored, copy: copy.place });
  if (verdict.do !== 'bring-back' || copy.place.is !== 'unreadable') return verdict;
  if (await isKeptAside(turn, copy.content)) return verdict;
  return compareAtStart({ stored, copy: { ...copy.place, canComeBack: false } });
}

/**
 * `tell` hears what the window has to say, first as soon as the two are compared, and hears it anew
 * when a later step changes that.
 */
async function compareAndAct(
  turn: StartTurn,
  until: AbortSignal,
  tell: (outcome: Partial<StartOutcome>) => void
) {
  // Together, so a copy that does not answer takes no time from the storage.
  const [found, copy] = await Promise.all([turn.read(), readCopy(until)]);
  const stored = storedPlace(found);
  const verdict = await verdictOf(turn, stored, copy);
  tell({});
  const walletId = found.id ?? null;
  if (verdict.do === 'stop') tell({ stop: verdict.because, walletId });
  if (verdict.do === 'stop' || verdict.do === 'open-as-it-is' || !('notes' in stored)) return;
  // A wallet that is gone does not open, also when the one after it cannot take its place.
  if (verdict.do === 'bring-back' && stored.is === 'wallet') tell({ stop: 'gone', walletId });

  const listed = listOf(copy.place);
  const isRemoved = verdict.do === 'finish-removal';
  const notes = withGone(stored.notes, listed, isRemoved ? null : found.id);
  if (isRemoved) await turn.remove(goesWithRemoval, besideAtStart({ copy, until }));
  if (verdict.do === 'bring-back' || (isRemoved && verdict.then === 'bring-back')) {
    if (copy.wallet === null) return;
    const isUnreadable = copy.place.is === 'unreadable';
    // Only now: what was put aside before goes with the wallet that was removed.
    if (isRemoved && isUnreadable && !(await isKeptAside(turn, copy.content))) return;
    const root = stateOf(copy.wallet);
    await turn.bringBack(
      root,
      {
        ...(verdict.do === 'bring-back' && verdict.putAside ? putAside(found.root) : {}),
        [WALLET_NOTES_KEY]: { ...noNotes, gone: notes.gone },
        [CAME_BACK_KEY]: true,
      },
      // What was put aside before stays there: no person removed or replaced a wallet.
      { ...goesWithWallet, isKept: isPutAside }
    );
    tell({ walletId: walletIdOf(root), hasComeBack: true });
    if (!isUnreadable) return;
    turn.begin();
    await makeCopy(root, { copy: copy.place, gone: notes.gone, until });
    return;
  }
  if (isRemoved) return;
  const isOpened = verdict.do === 'open';
  const next = { ...notes, isEmptyOnPurpose: !isOpened && notes.isEmptyOnPurpose };
  if (!isDeepEqual(next, stored.notes)) await turn.note({ [WALLET_NOTES_KEY]: next });
  // The local storage has the whole list before anything of the copy goes.
  if (isOpened) {
    const opened = {
      root: found.root,
      isLedger: stored.is === 'ledger',
      notes: next,
      copy,
      isPutAsideFirst: verdict.putAside,
    };
    const hasComeBack = (await turn.all())[CAME_BACK_KEY] === true;
    tell({ walletId, hasComeBack });
    tell({ walletId, hasComeBack, isCopyUnread: await matchCopy(turn, opened, until) });
    return;
  }
  // Without a wallet in the copy only its list is stored, when a name is missing there.
  const isListShort = copy.place.is === 'none' && next.gone.some(name => !listed.includes(name));
  if (verdict.copy === 'emptied' || isListShort) {
    turn.begin();
    await emptyCopy(copy.place, next.gone, until);
  }
}

/** By its kind alone: the message of an error can quote what is stored. */
function kindOf(error: unknown) {
  if (error instanceof StoredWalletError) return error.refusal;
  return error instanceof Error ? error.name : 'unknown';
}

/** Never fails, see above. */
export async function startStoredWallet(): Promise<StartOutcome> {
  if (!hasSecondCopy) return nothingToSay;
  let outcome: StartOutcome = { ...nothingToSay, isNotCompared: true };
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(new StoredWalletError('silent')), BESIDE_LIMIT_MS);
  try {
    await startWithStored(turn =>
      compareAndAct(turn, limit.signal, told => {
        outcome = { ...nothingToSay, ...told };
      })
    );
  } catch (error) {
    // The window that opens what is stored meets the same and says so.
    const isSaidNext = error instanceof StoredWalletError && error.refusal !== 'unknown';
    if (isSaidNext) return outcome;
    logger.error('The stored wallet was not compared with its copy', { error: kindOf(error) });
  } finally {
    clearTimeout(timer);
  }
  return outcome;
}

/** Once the person closed the notice that the wallet came back, no window shows it again. */
export async function forgetThatItCameBack(): Promise<void> {
  try {
    // `null` reads like no entry.
    await startWithStored(turn => turn.note({ [CAME_BACK_KEY]: null }));
  } catch (error) {
    logger.error('The notice was not closed for good', { error: kindOf(error) });
  }
}

/** When the extension was just installed: nothing is stored, and that is on purpose. */
export async function noteInstallation(): Promise<void> {
  if (!hasSecondCopy) return;
  try {
    await startWithStored(async turn => {
      const { id, notes } = await turn.read();
      if (id !== null || !isDeepEqual(notes, noNotes)) return;
      await turn.note({ [WALLET_NOTES_KEY]: { ...noNotes, isEmptyOnPurpose: true } });
    });
  } catch (error) {
    logger.error('The installation was not noted', { error: kindOf(error) });
  }
}

/**
 * The session for whoever signs in the service worker: nobody does before `start` has ended, and
 * nobody with the wallet it stopped for. Another one that is stored later is not that one. When
 * the storage failed before the wallet was compared, it is compared now, and until that is done
 * nobody signs. All who ask at the same time wait for one comparison.
 */
export function unlockedSessionAfter(start: Promise<StartOutcome>): typeof unlockedSession {
  let latest = start;
  async function compared() {
    const asked = latest;
    const outcome = await asked;
    if (!outcome.isNotCompared) return outcome;
    if (latest === asked) latest = startStoredWallet();
    return latest;
  }
  return {
    async get(key) {
      const { stop, walletId, isNotCompared } = await compared();
      if (isNotCompared) return {};
      // When nobody can say which wallet is stored, it counts as that one.
      if (stop !== null && (await storedWalletId().catch(() => walletId)) === walletId) return {};
      return unlockedSession.get(key);
    },
  };
}
