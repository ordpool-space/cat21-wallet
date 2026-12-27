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
 * No copy is made: a wallet without one opens, and what lies in the copy beside it stays there.
 * No removal is noted as begun, so none is finished here.
 */
import { isDeepEqual, unique } from 'remeda';

import { logger } from '@shared/logger';

import { type WalletNotes, compareAtStart } from './compare-stored-wallet';
import { goesWithWallet } from './goes-with-wallet';
import { isPutAside, stateAside } from './put-aside';
import { type CopyRecord, idOfCopied, walletCopy } from './wallet-copy';
import { WALLET_NOTES_KEY, noNotes, storedNotes } from './wallet-notes';
import {
  BESIDE_LIMIT_MS,
  STATE_VERSION,
  type StartTurn,
  StoredWalletError,
  startWithStored,
  walletIdOf,
} from './wallet-of-window';

type Places = Parameters<typeof compareAtStart>[0];
type CopiedWallet = NonNullable<CopyRecord['wallet']>;

/** All of them share one name, as they have no Secret Key here. */
const ledgerId = walletIdOf({ wallets: { ids: ['0'], entities: { 0: { type: 'ledger' } } } });

function storedPlace(
  { id, isDamaged, isNewer }: Awaited<ReturnType<StartTurn['read']>>,
  notes: WalletNotes | undefined
): Places['stored'] {
  if (notes === undefined) return { is: 'unreadable' };
  if (isDamaged) return { is: 'damaged', notes };
  if (id === undefined) return { is: 'unreadable' };
  if (id === null) return { is: 'none', notes };
  return id === ledgerId ? { is: 'ledger', isNewer, notes } : { is: 'wallet', id, isNewer, notes };
}

interface FoundCopy {
  place: Places['copy'];
  wallet: CopiedWallet | null;
}

/** A database that fails says as little as one that does not answer. */
async function readCopy(until: AbortSignal): Promise<FoundCopy> {
  try {
    const found = await walletCopy.read(until);
    switch (found.is) {
      case 'none':
        return { place: { is: 'none', gone: [] }, wallet: null };
      case 'newer':
        return { place: found, wallet: null };
      case 'unreadable':
        return { place: { is: 'unreadable', id: found.id }, wallet: null };
      default: {
        const { wallet, gone } = found.record;
        const id = wallet && idOfCopied(wallet);
        if (id === null) return { place: { is: 'none', gone }, wallet: null };
        return { place: { is: 'wallet', id, gone }, wallet };
      }
    }
  } catch (error) {
    logger.error('The second copy of the wallet could not be read', { error: String(error) });
    return { place: { is: 'silent' }, wallet: null };
  }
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

/** The notes with the list of the copy in them. What `begun` names is not stored here, so it is gone. */
function evenNotes(notes: WalletNotes, copy: Places['copy']): WalletNotes {
  const { begun } = notes;
  const listed = 'gone' in copy ? copy.gone : [];
  const gone = unique([...notes.gone, ...listed, ...(begun === null ? [] : [begun])]);
  return { ...notes, begun: null, gone };
}

async function emptyCopy(copy: Places['copy'], gone: WalletNotes['gone'], until: AbortSignal) {
  const id = 'id' in copy ? copy.id : null;
  try {
    const mayTake = {
      wallets: id === null ? [] : [id],
      isUnreadableToo: copy.is === 'unreadable',
    };
    await walletCopy.empty(gone, mayTake, until);
  } catch (error) {
    // The next start tries it again.
    logger.error('The copy of a removed wallet is still there', { error: String(error) });
  }
}

async function compareAndAct(turn: StartTurn, until: AbortSignal) {
  // Together, so a copy that does not answer takes no time from the storage.
  const [found, storedBefore, copy] = await Promise.all([
    turn.read(),
    storedNotes(),
    readCopy(until),
  ]);
  const stored = storedPlace(found, storedBefore);
  const verdict = compareAtStart({ stored, copy: copy.place });
  if (verdict.do === 'stop' || verdict.do === 'open-as-it-is' || !('notes' in stored)) return;
  if (verdict.do === 'finish-removal') return;

  const notes = evenNotes(stored.notes, copy.place);
  if (verdict.do === 'bring-back') {
    if (copy.wallet === null) return;
    await turn.bringBack(
      stateOf(copy.wallet),
      {
        ...(verdict.putAside ? stateAside(found.root) : {}),
        [WALLET_NOTES_KEY]: { ...noNotes, gone: notes.gone },
      },
      // What was put aside before stays there: no person removed or replaced a wallet.
      { ...goesWithWallet, isKept: isPutAside }
    );
    return;
  }
  const isOpened = verdict.do === 'open';
  const next = { ...notes, isEmptyOnPurpose: !isOpened && notes.isEmptyOnPurpose };
  if (!isDeepEqual(next, stored.notes)) await turn.note({ [WALLET_NOTES_KEY]: next });
  // The local storage has the whole list before anything of the copy goes.
  if (verdict.copy === 'emptied' && !(isOpened && verdict.putAside)) {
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
  try {
    await startWithStored(async turn => {
      const [{ id }, notes] = await Promise.all([turn.read(), storedNotes()]);
      if (id !== null || !isDeepEqual(notes, noNotes)) return;
      await turn.note({ [WALLET_NOTES_KEY]: { ...noNotes, isEmptyOnPurpose: true } });
    });
  } catch (error) {
    logger.error('The installation was not noted', { error: kindOf(error) });
  }
}
