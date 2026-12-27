/**
 * The start of a window, before it opens the stored wallet, and of the service worker: compares
 * the stored wallet with its second copy (`compareAtStart`) and does what follows, in one turn
 * of the lock.
 *
 * It never keeps a window from going on: `openStoredWallet` says next what is stored. A start
 * that stops writes nothing in either place. When the storage is silent, or what is stored is
 * unreadable or damaged, the window shows the page of that. For every other reason to stop it
 * opens what is stored, or offers to make a wallet.
 *
 * Nothing of it happens before the switch (`second-copy-switch.ts`). No copy is made: a wallet
 * without one opens, and what lies in the copy beside it stays there.
 */
import { isDeepEqual } from 'remeda';

import { logger } from '@shared/logger';

import { besideAtStart } from './beside-stored-wallet';
import { compareAtStart } from './compare-stored-wallet';
import { type FoundCopy, emptyCopy, readCopy } from './copy-place';
import { goesWithRemoval, goesWithWallet, unlockedSession } from './goes-with-wallet';
import { isPutAside, stateAside } from './put-aside';
import { hasSecondCopy } from './second-copy-switch';
import { WALLET_NOTES_KEY, noNotes, withGone } from './wallet-notes';
import {
  BESIDE_LIMIT_MS,
  STATE_VERSION,
  type StartTurn,
  StoredWalletError,
  ledgerId,
  startWithStored,
} from './wallet-of-window';

type Places = Parameters<typeof compareAtStart>[0];
type CopiedWallet = NonNullable<FoundCopy['wallet']>;

function storedPlace({
  id,
  notes,
  isDamaged,
  isNewer,
}: Awaited<ReturnType<StartTurn['read']>>): Places['stored'] {
  if (notes === undefined) return { is: 'unreadable' };
  if (isDamaged) return { is: 'damaged', notes };
  if (id === undefined) return { is: 'unreadable' };
  if (id === null) return { is: 'none', notes };
  return id === ledgerId ? { is: 'ledger', isNewer, notes } : { is: 'wallet', id, isNewer, notes };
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

async function compareAndAct(turn: StartTurn, until: AbortSignal) {
  // Together, so a copy that does not answer takes no time from the storage.
  const [found, copy] = await Promise.all([turn.read(), readCopy(until)]);
  const stored = storedPlace(found);
  const verdict = compareAtStart({ stored, copy: copy.place });
  if (verdict.do === 'stop' || verdict.do === 'open-as-it-is' || !('notes' in stored)) return;

  const listed = 'gone' in copy.place ? copy.place.gone : [];
  const isRemoved = verdict.do === 'finish-removal';
  const notes = withGone(stored.notes, listed, isRemoved ? null : found.id);
  if (isRemoved) await turn.remove(goesWithRemoval, besideAtStart({ copy, until }));
  if (verdict.do === 'bring-back' || (isRemoved && verdict.then === 'bring-back')) {
    if (copy.wallet === null) return;
    await turn.bringBack(
      stateOf(copy.wallet),
      {
        ...(verdict.do === 'bring-back' && verdict.putAside ? stateAside(found.root) : {}),
        [WALLET_NOTES_KEY]: { ...noNotes, gone: notes.gone },
      },
      // What was put aside before stays there: no person removed or replaced a wallet.
      { ...goesWithWallet, isKept: isPutAside }
    );
    return;
  }
  if (isRemoved) return;
  const isOpened = verdict.do === 'open';
  const next = { ...notes, isEmptyOnPurpose: !isOpened && notes.isEmptyOnPurpose };
  if (!isDeepEqual(next, stored.notes)) await turn.note({ [WALLET_NOTES_KEY]: next });
  // The local storage has the whole list before anything of the copy goes.
  const isEmptied = verdict.copy === 'emptied' && !(isOpened && verdict.putAside);
  // Without a wallet in the copy only its list is stored, when a name is missing there.
  const isListShort =
    verdict.copy === 'stays' &&
    copy.place.is === 'none' &&
    next.gone.some(name => !listed.includes(name));
  if (isEmptied || isListShort) {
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
export async function startStoredWallet(): Promise<void> {
  if (!hasSecondCopy) return;
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(new StoredWalletError('silent')), BESIDE_LIMIT_MS);
  try {
    await startWithStored(turn => compareAndAct(turn, limit.signal));
  } catch (error) {
    // The window that opens what is stored meets the same and says so.
    const isSaidNext = error instanceof StoredWalletError && error.refusal !== 'unknown';
    if (isSaidNext) return;
    logger.error('The stored wallet was not compared with its copy', { error: kindOf(error) });
  } finally {
    clearTimeout(timer);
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

/** The session for whoever signs in the service worker: nobody does before `start` has ended. */
export function unlockedSessionAfter(start: Promise<void>): typeof unlockedSession {
  return {
    async get(key) {
      await start;
      return unlockedSession.get(key);
    },
  };
}
