import type { WalletNotes } from './compare-stored-wallet';
import { StoredWalletError } from './wallet-of-window';

/** The one entry of the local storage the notes are in. */
export const WALLET_NOTES_KEY = 'cat21:wallet-notes';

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
function readNotes(value: unknown): WalletNotes | undefined {
  if (value === undefined || value === null) return noNotes;
  if (!isRecord(value)) return undefined;
  const { begun, gone, isEmptyOnPurpose, isBesideUnknownCopy } = value;
  if (begun !== null && !isFilledText(begun)) return undefined;
  if (!Array.isArray(gone) || !gone.every(isFilledText)) return undefined;
  if (typeof isEmptyOnPurpose !== 'boolean' || typeof isBesideUnknownCopy !== 'boolean')
    return undefined;
  return { begun, gone, isEmptyOnPurpose, isBesideUnknownCopy };
}

/** Only inside a turn of `wallet-of-window.ts`, which also writes them. */
export async function storedNotes(): Promise<WalletNotes | undefined> {
  try {
    const stored = await chrome.storage.local.get(WALLET_NOTES_KEY);
    return readNotes(stored[WALLET_NOTES_KEY]);
  } catch (cause) {
    throw new StoredWalletError('unreadable', { cause });
  }
}
