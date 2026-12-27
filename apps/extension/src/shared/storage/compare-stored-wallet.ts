/**
 * What the stored wallet and its second copy say together, and what follows from it. Pure:
 * `wallet-of-window.ts` reads both and acts, in one turn of its lock.
 *
 * Two rules hold for every combination: a wallet no note names is never deleted and never
 * replaced without being put aside, and a wallet that a note names, in a place that could be
 * read, is never opened and never brought back.
 *
 * To put aside is to keep a whole content in the local storage under another name, with the
 * fingerprint of the wallet in it, read back and compared. It goes in the step that removes the
 * own wallet or puts another one in its place. With a new password only what holds no readable
 * wallet, or the same one, goes. When it cannot be kept, nothing takes its place.
 */
import type { GoneWallets } from './wallet-copy';

/** Beside the stored wallet, in one entry of the local storage. */
export interface WalletNotes {
  /**
   * The wallet whose removal a person confirmed and which is not finished yet. Written before
   * the deletion, and the only note a start deletes a wallet for. It goes in the write that
   * brings the name on the list. While it stands nobody signs, and with no wallet stored it
   * counts like `isEmptyOnPurpose`. It is taken back only when the wallet surely stays.
   */
  begun: string | null;
  gone: GoneWallets;
  /**
   * That no wallet is stored on purpose: it was removed, or the wallet was just installed. It
   * counts only while the copy cannot be read, and goes in the write that stores a wallet. A
   * removal notes it in the write right after the deletion.
   */
  isEmptyOnPurpose: boolean;
  /**
   * That the stored wallet was stored while nobody could read the copy: every such write notes
   * it. A wallet that turns up in the copy later is then no reason to stop. A list goes before
   * this note, and the note goes as soon as the wallet surely has its own copy, or, with a
   * Ledger, the copy is empty.
   */
  isBesideUnknownCopy: boolean;
}

type StoredPlace =
  /** The local storage gave no answer in time, so the notes are not known either. */
  | { is: 'silent' }
  /**
   * It answered, and this build cannot say which wallet is there, or it cannot read the notes.
   */
  | { is: 'unreadable' }
  /** A state of the layout of today whose Secret Key nobody can ever read (`isDamaged`). */
  | { is: 'damaged'; notes: WalletNotes }
  | { is: 'none'; notes: WalletNotes }
  /** `isNewer`: the state is of a newer version of the wallet. */
  | { is: 'wallet'; id: string; isNewer: boolean; notes: WalletNotes }
  | { is: 'ledger'; isNewer: boolean; notes: WalletNotes };

type CopyPlace =
  | { is: 'silent' }
  | { is: 'newer' }
  /** The record or its list cannot be read. `id` names the wallet that still can. */
  | { is: 'unreadable'; id: string | null }
  | { is: 'none'; gone: GoneWallets }
  | { is: 'wallet'; id: string; gone: GoneWallets };

interface Places {
  stored: StoredPlace;
  copy: CopyPlace;
}

type StopReason =
  | 'silent'
  | 'unreadable'
  /** The stored wallet is damaged, and the copy holds none that may come back. */
  | 'damaged'
  /** The same, and the copy cannot be read now: it may still hold the wallet. */
  | 'damaged-copy-not-known'
  /** Two different wallets, and no note says which one is left. */
  | 'two-wallets'
  /** The stored wallet is one that is gone, and the one after it is nowhere. */
  | 'gone'
  /** The same, and the copy cannot be read now: it may hold the one after it. */
  | 'gone-copy-not-known'
  /**
   * No wallet is stored, not on purpose, and the copy cannot be read. The only stop with a way to
   * a new wallet: once the person ticked that they have none here, or have its Secret Key.
   */
  | 'copy-not-known';

type StartVerdict =
  /**
   * `made`: of the stored wallet. With `putAside`, what the copy holds is put aside before; when
   * that fails, the wallet opens all the same, and the copy and the notes stay as they are.
   */
  | { do: 'open'; copy: 'stays' | 'made' | 'emptied'; putAside: boolean }
  /** The state is of a newer version, so the start writes nothing, in neither place. */
  | { do: 'open-as-it-is' }
  /**
   * The wallet of the copy is stored again. One write stores it, the lists, limits that begin
   * anew with agent mode off, and, with `putAside`, the damaged state under another name.
   */
  | { do: 'bring-back'; putAside: boolean }
  /**
   * The removal of the wallet `begun` names ends, also when that wallet is deleted already. One
   * write brings it on the list, notes "on purpose" and takes `begun` away. Another wallet in the
   * copy comes back.
   */
  | { do: 'finish-removal'; copy: 'stays' | 'emptied'; then: 'no-wallet' | 'bring-back' }
  /** None is stored, and one can be made. */
  | { do: 'no-wallet'; copy: 'stays' | 'emptied' }
  /** Nothing is written, and no wallet can be made, but for `copy-not-known`. */
  | { do: 'stop'; because: StopReason };

/** At the start of a window and of the service worker. */
export type CompareAtStart = (places: Places) => StartVerdict;

/**
 * Directly before the copy is emptied for a change of the wallet `own` names. `take`: it holds
 * that wallet or one that is gone. `take-unreadable`: no other wallet can be read in it, so a
 * confirmed removal deletes it. `leave`: another one is there, or nobody can say. A removal
 * whose note is stored goes on beside a copy it leaves, and one without the note stops. A new
 * password and another wallet are refused with both of the last two.
 */
export type CompareBeforeEmptying = (
  copy: CopyPlace,
  own: string,
  notes: WalletNotes
) => 'nothing-there' | 'take' | 'take-unreadable' | 'leave';
