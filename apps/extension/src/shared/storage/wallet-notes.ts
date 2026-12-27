/**
 * The notes beside the stored wallet, and how they are read. Pure: only `wallet-of-window.ts`
 * reads and writes the entry, in one step with the wallet.
 */
import { unique } from 'remeda';

/**
 * The names (`walletIdOf`) of the wallets that are gone: removed, replaced, or stored anew
 * under another password. A name comes on the list in the write that puts another wallet in the
 * place of that one, or, for a removal, in the write right after the deletion. So it never stands
 * beside the stored wallet it names, and the list only grows. Never the name of a Ledger: all
 * of them share one. The local storage has the list too, and both places get both lists at
 * every start and before every emptying.
 */
export type GoneWallets = readonly string[];

/**
 * In one entry of the local storage, which outlives the wallet. Notes that cannot be read stop
 * the start, so a later version of the wallet keeps these four fields as they are: this build
 * reads them beside whatever is new, and drops the rest when it writes. What must not be
 * dropped needs an entry of its own.
 */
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

/** The one entry of the local storage the notes are in. */
export const WALLET_NOTES_KEY = 'cat21:wallet-notes';

/**
 * `true` once a wallet was brought back from its copy, until the person closed the notice of it. An
 * entry of its own, because the service worker brings it back too and has no window to say so. It
 * goes with the wallet.
 */
export const CAME_BACK_KEY = 'cat21:wallet-came-back';

export const noNotes: WalletNotes = {
  begun: null,
  gone: [],
  isEmptyOnPurpose: false,
  isBesideUnknownCopy: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFilledText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** `undefined` when they cannot be read: they are never taken for none. */
export function readNotes(value: unknown): WalletNotes | undefined {
  if (value === undefined || value === null) return noNotes;
  if (!isRecord(value)) return undefined;
  const { begun, gone, isEmptyOnPurpose, isBesideUnknownCopy } = value;
  if (begun !== null && !isFilledText(begun)) return undefined;
  if (!Array.isArray(gone) || !gone.every(isFilledText)) return undefined;
  if (typeof isEmptyOnPurpose !== 'boolean' || typeof isBesideUnknownCopy !== 'boolean')
    return undefined;
  return { begun, gone, isEmptyOnPurpose, isBesideUnknownCopy };
}

/** The names on the list of notes, also when the rest of them cannot be read. */
export function namesIn(value: unknown): GoneWallets {
  return isRecord(value) && Array.isArray(value.gone) ? value.gone.filter(isFilledText) : [];
}

/**
 * The notes with more names on the list. What `begun` names goes there too, unless it is the
 * wallet that is `stored`: otherwise that one is gone already.
 */
export function withGone(
  notes: WalletNotes,
  names: GoneWallets,
  stored: string | null | undefined
): WalletNotes {
  const { begun } = notes;
  const isFinished = begun !== null && begun !== stored;
  const gone = unique([...notes.gone, ...names, ...(isFinished ? [begun] : [])]);
  return { ...notes, begun: isFinished ? null : begun, gone };
}
