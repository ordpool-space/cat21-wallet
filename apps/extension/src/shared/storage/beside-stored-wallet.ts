import { logger } from '@shared/logger';

import { compareBeforeEmptying } from './compare-stored-wallet';
import { type FoundCopy, emptyCopy, readCopy } from './copy-place';
import { hasSecondCopy } from './second-copy-switch';
import { WALLET_NOTES_KEY, type WalletNotes, noNotes, withGone } from './wallet-notes';
import { type Beside, StoredWalletError, ledgerId } from './wallet-of-window';

type Stored = Parameters<Beside['beforeRemoval']>[0];

/**
 * The wallet a removal is of, as the notes name it: `null` for a Ledger and for a damaged wallet.
 * With none stored it is the one whose removal has begun.
 */
function removedId({ id, notes }: Stored) {
  if (id === null) return notes?.begun ?? null;
  return id === undefined || id === ledgerId ? null : id;
}

function whenNotDone(cause: unknown) {
  logger.error('What lies beside the wallet was not brought up to date', { error: String(cause) });
}

/** At a start: the copy as it was found, and the one deadline for all of the start. */
interface AtStart {
  copy: FoundCopy;
  until: AbortSignal;
}

function besideWith(atStart?: AtStart): Beside {
  return {
    beforeStoring(_next, { id, notes }) {
      if (notes === undefined) return Promise.reject(new StoredWalletError('unreadable'));
      const next = { ...withGone(notes, [], id), isEmptyOnPurpose: false };
      const isSame = !notes.isEmptyOnPurpose && next.begun === notes.begun;
      return Promise.resolve(isSame ? {} : { [WALLET_NOTES_KEY]: next });
    },
    afterStoring: () => Promise.resolve(),
    notStored: () => Promise.resolve(),

    async beforeRemoval(stored, turn, endUnlock) {
      if (stored.notes === undefined) throw new StoredWalletError('unreadable');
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
      const held = compareBeforeEmptying(place, own ?? '', notes);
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
      if (compareBeforeEmptying(place, '', notes) !== 'leave') await emptyCopy(place, gone, until);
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
  beforeRemoval: () => Promise.resolve(),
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
