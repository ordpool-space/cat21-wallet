/**
 * The messages that stay, over a reload of their window. The session storage of a page belongs
 * to its window alone and ends with it. It gets no sentence, no recipient and no amount: only
 * which result it is, the transactions, and the hash of where they were sent from. A message
 * with words of its own is none of a send and is not stored.
 */
import { resultText } from '@shared/cat21/outcome-unknown';
import { logger } from '@shared/logger';

import type { KeptMessage } from './use-toast';

const storageKey = 'cat21-kept-messages';
const results = ['sent', 'failed', 'unknown'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** A txid, or a hash as `shownWallet` makes it. */
function isHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
}

function toStore(kept: KeptMessage) {
  if ('limitsOf' in kept) return [];
  const { message, txids, sentFrom } = kept;
  const result = results.find(name => resultText[name] === message);
  return result ? [{ result, txids, sentFrom }] : [];
}
/** Each entry is checked by itself: a damaged one takes no other with it. */
function fromStore(entry: unknown): KeptMessage[] {
  if (!isRecord(entry)) return [];
  const { txids, sentFrom } = entry;
  const result = results.find(name => name === entry.result);
  if (!result || !isHash(sentFrom)) return [];
  if (!Array.isArray(txids) || !txids.every(isHash)) return [];
  return [{ message: resultText[result], txids, sentFrom }];
}

/** Only the kind of the error: its text may quote what is stored. */
function note(what: string, error: unknown) {
  logger.error(what, { error: isRecord(error) ? error.name : 'unknown' });
}

export function readKeptMessages(): KeptMessage[] {
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(stored) ? stored.flatMap(fromStore) : [];
  } catch (error) {
    note('The messages that stay could not be read', error);
    return [];
  }
}

/** The window shows them all the same when this fails. */
export function storeKeptMessages(kept: readonly KeptMessage[]) {
  const entries = kept.flatMap(toStore);
  try {
    if (entries.length === 0) window.sessionStorage.removeItem(storageKey);
    else window.sessionStorage.setItem(storageKey, JSON.stringify(entries));
  } catch (error) {
    note('The messages that stay could not be stored', error);
  }
}
