import { isDeepEqual } from 'remeda';

import { logger } from '@shared/logger';

import { compareBeforeEmptying } from './compare-stored-wallet';
import { type FoundCopy, emptyCopy, makeCopy, readCopy } from './copy-place';
import { goesWithNewPassword } from './put-aside';
import { hasSecondCopy } from './second-copy-switch';
import { isSaidToHaveNoWallet } from './start-outcome';
import { WALLET_NOTES_KEY, type WalletNotes, namesIn, noNotes, withGone } from './wallet-notes';
import { type Beside, StoredWalletError, ledgerId } from './wallet-of-window';
import { piecesIn, walletPartsOf } from './wallet-pieces';

type Stored = Parameters<Beside['beforeRemoval']>[0];
type Turn = Parameters<Beside['beforeRemoval']>[1];

/**
 * The wallet a removal is of, as the notes name it: `null` for a Ledger and for a damaged wallet.
 * With none stored it is the one whose removal has begun.
 */
function removedId({ id, notes }: Stored) {
  if (id === null) return notes?.begun ?? null;
  return id === undefined || id === ledgerId ? null : id;
}

/** What the copy may hold of the wallet in `root`, which the notes name `id`. */
function ownOf({ root }: Pick<Stored, 'root'>, id: string | null) {
  return { id: id ?? '', pieces: piecesIn(walletPartsOf(root)) };
}

function whenNotDone(cause: unknown) {
  logger.error('What lies beside the wallet was not brought up to date', { error: String(cause) });
}

/**
 * Nothing was changed, because the copy could not be brought up to date: nobody knows what is in
 * it, or it cannot be emptied.
 */
export class CopyInTheWayError extends StoredWalletError {
  constructor(options?: { cause: unknown }) {
    super('silent', options);
  }
}

/**
 * A removal a person confirmed for a wallet that can be read beside notes that cannot. Nobody can
 * note there that it has begun, so the removal is refused as soon as anything can be recognised in
 * the copy that may be another wallet: a wallet no list names, or a salt, an encrypted key or a
 * fingerprint that is not of the stored one. A copy of a newer version or without an answer refuses
 * it too. One in which nobody can recognise anything goes with the wallet, because a person confirmed
 * the removal. It answers the new notes, for the write in which the wallet goes: before it, the notes
 * are the same as ever, and after it, no wallet is left beside notes nobody can read.
 */
async function beforeRemovalBesideUnreadable(stored: Stored, turn: Turn) {
  const own = removedId(stored);
  const known = { ...noNotes, gone: namesIn((await turn.all())[WALLET_NOTES_KEY]) };
  const { place } = await readCopy(turn.limit);
  const held = compareBeforeEmptying(place, ownOf(stored, own), known);
  // The list of the copy stays there too, so it is in both places.
  const notes = withGone(known, 'gone' in place ? place.gone : [], null);
  const isEmpty =
    held === 'nothing-there' ||
    (held !== 'leave' && (await emptyCopy(place, notes.gone, turn.limit)));
  if (!isEmpty) throw new StoredWalletError('silent');
  const { gone } = withGone(notes, own === null ? [] : [own], null);
  return { [WALLET_NOTES_KEY]: { ...noNotes, gone, isEmptyOnPurpose: true } };
}

/** At a start: the copy as it was found, and the one deadline for all of the start. */
interface AtStart {
  copy: FoundCopy;
  until: AbortSignal;
}

function besideWith(atStart?: AtStart): Beside {
  return {
    async beforeStoring(next, { root, id, notes }, turn) {
      if (notes === undefined || id === undefined) throw new StoredWalletError('unreadable');
      const isReplaced = id !== null;
      const { place } = await readCopy(turn.limit);
      // With none stored, a wallet whose removal has begun is gone.
      const held = compareBeforeEmptying(place, ownOf({ root }, id ?? notes.begun), notes);
      // The next start brings that one back.
      if (!isReplaced && held === 'leave' && place.is === 'wallet')
        throw new StoredWalletError('changed');
      const isUnknown = held === 'leave' || held === 'take-unreadable';
      // Beside a copy nobody can read a wallet is made only where none is expected to be.
      const isNoneExpected =
        notes.isEmptyOnPurpose || notes.begun !== null || isSaidToHaveNoWallet();
      const mayStay = isReplaced ? next.isSameWallet : isNoneExpected;
      // A new password goes on beside a copy that gives no answer: whoever has the words is not
      // kept out by it. One that holds another wallet, or cannot be read, waits for the next start.
      const isInTheWay = isReplaced && place.is !== 'silent' && place.is !== 'newer';
      if (isUnknown && (!mayStay || isInTheWay)) throw new CopyInTheWayError();

      const listed = 'gone' in place ? place.gone : [];
      let isLeft = isUnknown;
      if (held === 'take') {
        const even = withGone(notes, listed, id ?? notes.begun);
        // The local storage has the whole list before anything of the copy goes.
        if (!isDeepEqual(even, notes)) {
          await turn.note({ [WALLET_NOTES_KEY]: even }).catch((cause: unknown) => {
            throw new CopyInTheWayError({ cause });
          });
        }
        isLeft = !(await emptyCopy(place, even.gone, turn.limit));
        if (isLeft && !mayStay) throw new CopyInTheWayError();
      }

      const old = isReplaced && id !== ledgerId ? [id] : [];
      const after = {
        ...withGone(notes, [...listed, ...old], next.id),
        isEmptyOnPurpose: false,
        // A new password only keeps the note: nobody said that no other wallet is expected here,
        // so one that answers later stops the start, and the person decides.
        isBesideUnknownCopy: isReplaced ? isLeft && notes.isBesideUnknownCopy : isUnknown,
      };
      // `null` reads like no entry. Another wallet takes the rest along (`replaceStoredWallet`).
      const left = isReplaced ? goesWithNewPassword(await turn.all(), root) : [];
      return {
        ...Object.fromEntries(left.map(name => [name, null])),
        ...(isDeepEqual(after, notes) ? {} : { [WALLET_NOTES_KEY]: after }),
      };
    },

    async afterStoring({ root, id }, _before, turn) {
      const notes = await turn.notes();
      if (notes === undefined) throw new StoredWalletError('unreadable');
      // The next start looks again, and puts aside what it finds then.
      if (notes.isBesideUnknownCopy) return;
      const { place } = await readCopy(turn.limit);
      const held = compareBeforeEmptying(place, ownOf({ root }, null), notes);
      // What cannot be read is put aside before anything takes its place, which the start does.
      if (held !== 'take' && held !== 'nothing-there') return;
      if (id === ledgerId) await emptyCopy(place, notes.gone, turn.limit);
      else await makeCopy(root, { copy: place, gone: notes.gone, until: turn.limit });
    },

    async notStored(_next, { root, id }, turn) {
      if (id === null) return;
      const notes = await turn.notes();
      if (notes === undefined) throw new StoredWalletError('unreadable');
      const { place } = await readCopy(turn.limit);
      if (place.is !== 'none') return;
      await makeCopy(root, { copy: place, gone: notes.gone, until: turn.limit });
    },

    async beforeRemoval(stored, turn, endUnlock) {
      if (stored.notes === undefined) {
        // A start removes only what a note names, and without a name nobody knows what would go.
        if (atStart || typeof stored.id !== 'string') throw new StoredWalletError('unreadable');
        return beforeRemovalBesideUnreadable(stored, turn);
      }
      const until = atStart?.until ?? turn.limit;
      const own = removedId(stored);
      let notes: WalletNotes = { ...withGone(stored.notes, [], own), begun: own };
      let hasBegun = own !== null && stored.notes.begun === own;
      if (own !== null && !hasBegun) {
        await turn.note({ [WALLET_NOTES_KEY]: notes }).catch(() => undefined);
        hasBegun = (await turn.notes())?.begun === own;
        // Nothing says then that nobody may sign, so nobody can.
        if (!hasBegun) await endUnlock();
      }

      const { place } = atStart?.copy ?? (await readCopy(until));
      const held = compareBeforeEmptying(place, ownOf(stored, own), notes);
      // It can take the place of the damaged one, which the next start does.
      if (stored.id === undefined && place.is === 'wallet' && held === 'leave')
        throw new StoredWalletError('changed');
      let isEmpty = held === 'nothing-there';
      if (held === 'take' || held === 'take-unreadable') {
        const listed = 'gone' in place ? place.gone : [];
        const isEven = listed.every(name => notes.gone.includes(name));
        notes = { ...notes, gone: withGone(notes, listed, own).gone };
        const isNoted =
          isEven ||
          (await turn.note({ [WALLET_NOTES_KEY]: notes }).then(
            () => true,
            () => false
          ));
        isEmpty = isNoted && (await emptyCopy(place, notes.gone, until));
      }
      // Without the note nobody finishes it, and the copy would bring the wallet back.
      if (own !== null && !hasBegun && !isEmpty) throw new StoredWalletError('silent');
      return {};
    },

    async afterRemoval(stored, turn, unwritten) {
      const until = atStart?.until ?? turn.limit;
      const own = removedId(stored);
      const before = await turn.notes();
      if (before === undefined) throw new StoredWalletError('unreadable');
      const { gone } = withGone(before, own === null ? [] : [own], null);
      const notes = { ...noNotes, gone, isEmptyOnPurpose: true };
      await turn.note({ ...unwritten, [WALLET_NOTES_KEY]: notes });
      const { place } = await readCopy(until);
      if (compareBeforeEmptying(place, ownOf(stored, null), notes) !== 'leave')
        await emptyCopy(place, gone, until);
    },

    async notRemoved(stored, turn) {
      // A start removes only what a person confirmed, so the next one tries it again.
      if (atStart || stored.notes === undefined) return;
      const notes = await turn.notes();
      if (notes === undefined) throw new StoredWalletError('unreadable');
      if (notes.begun === null || notes.begun !== stored.id) return;
      await turn.note({ [WALLET_NOTES_KEY]: { ...notes, begun: null } });
      if ((await turn.notes())?.begun !== null) throw new StoredWalletError('unknown');
    },

    whenNotDone,
  };
}

const nothingBeside: Beside = {
  beforeStoring: () => Promise.resolve({}),
  afterStoring: () => Promise.resolve(),
  notStored: () => Promise.resolve(),
  beforeRemoval: () => Promise.resolve({}),
  afterRemoval: () => Promise.resolve(),
  notRemoved: () => Promise.resolve(),
  whenNotDone,
};

/** What the wallet keeps beside the stored one, for every window and the service worker. */
export const besideStoredWallet = hasSecondCopy ? besideWith() : nothingBeside;

/** The same for a start that finishes a removal. */
export function besideAtStart(atStart: AtStart) {
  return besideWith(atStart);
}
