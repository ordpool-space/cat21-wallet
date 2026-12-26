/**
 * The bytes of the transactions this wallet sent, for the fee dialog: a replacement is
 * built from the transaction itself, and the wallet knows best what it signed. In
 * `chrome.storage.session` like the notes of its coins, so a lock leaves them and the end
 * of the browser session does not. The service worker is their only writer.
 *
 * They are written after the transaction left, in a write of their own, so keeping them
 * can hold up no note and no send. Without them the dialog reads the transaction from the
 * network and says so.
 */
import type { NetworkConfiguration } from '@leather.io/models';

import {
  type SpendAttempt,
  fixedNetworkIdOf,
  isFixedNetworkId,
  isTxid,
} from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';

import { hasWalletOf } from './order-in-use';

export const SENT_TRANSACTIONS_KEY = 'cat21:sent-transactions';

/**
 * The most hex characters kept in all, newest first. A transaction nodes relay has at most
 * 800,000 (`MAX_TX_BYTES`), so the newest one always fits.
 */
export const MAX_KEPT_HEX = 1_000_000;

interface SentTransaction extends Pick<SpendAttempt, 'network' | 'txid' | 'accountId'> {
  rawTx: string;
}

interface SentTransactionsDeps {
  /** `chrome.storage.session`. */
  area: {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
  };
  /** The one queue of the session records (`createOneAtATime`). */
  inTurn<T>(step: () => Promise<T>): Promise<T>;
  /** The stored redux root (`persist:root`). */
  readRoot(): Promise<unknown>;
  /** The network configuration the wallet has stored under this id; undefined for none. */
  networkOf(networkId: string): Promise<NetworkConfiguration | undefined>;
}

function isSentTransaction(value: unknown): value is SentTransaction {
  return (
    typeof value === 'object' &&
    value !== null &&
    'network' in value &&
    'txid' in value &&
    'accountId' in value &&
    'rawTx' in value &&
    isFixedNetworkId(value.network) &&
    isTxid(value.txid) &&
    typeof value.accountId === 'string' &&
    typeof value.rawTx === 'string'
  );
}

/** The newest ones that fit together. */
function withinLimit(newestFirst: SentTransaction[]): SentTransaction[] {
  let length = 0;
  return newestFirst.filter(({ rawTx }) => {
    length += rawTx.length;
    return length <= MAX_KEPT_HEX;
  });
}

export function createSentTransactions({
  area,
  inTurn,
  readRoot,
  networkOf,
}: SentTransactionsDeps) {
  /** What is kept, newest first; null for records nobody can read. */
  async function load(): Promise<SentTransaction[] | null> {
    const stored = (await area.get(SENT_TRANSACTIONS_KEY))[SENT_TRANSACTIONS_KEY];
    if (stored === undefined) return [];
    return Array.isArray(stored) && stored.every(isSentTransaction) ? stored : null;
  }

  return {
    /**
     * Keeps a transaction that left or may have left. Never rejects: whatever fails here,
     * the send stays as it is. A wallet that was removed meanwhile leaves nothing behind.
     */
    async keep({ accountId, network, txid }: SpendAttempt, rawTx: string): Promise<void> {
      try {
        await inTurn(async () => {
          if (!hasWalletOf(await readRoot(), accountId)) return;
          // Records nobody can read are of no use to the dialog, so they give way.
          const earlier = (await load()) ?? [];
          const others = earlier.filter(sent => sent.network !== network || sent.txid !== txid);
          const kept = withinLimit([{ network, txid, accountId, rawTx }, ...others]);
          await area.set({ [SENT_TRANSACTIONS_KEY]: kept });
        });
      } catch (err) {
        logger.error('A transaction that was sent is not kept', err);
      }
    },

    /** The bytes of a transaction sent on a network; null for one that is not kept. */
    async bytesOf(networkId: string, txid: string): Promise<string | null> {
      const configuration = await networkOf(networkId);
      if (!configuration) throw new Error('The network is not one of the wallet.');
      const network = fixedNetworkIdOf(configuration);
      const kept = await inTurn(load);
      if (!kept) throw new Error('The kept transactions cannot be read.');
      return kept.find(sent => sent.network === network && sent.txid === txid)?.rawTx ?? null;
    },

    /** Drops what a wallet sent that is no longer stored. Never rejects. */
    async forgetRemovedWallets(): Promise<void> {
      try {
        await inTurn(async () => {
          const stored = (await area.get(SENT_TRANSACTIONS_KEY))[SENT_TRANSACTIONS_KEY];
          if (!Array.isArray(stored) || stored.length === 0) return;
          const root = await readRoot();
          const kept = stored.filter(
            sent => isSentTransaction(sent) && hasWalletOf(root, sent.accountId)
          );
          if (kept.length === stored.length) return;
          await area.set({ [SENT_TRANSACTIONS_KEY]: kept });
        });
      } catch (err) {
        logger.error('What a removed wallet sent could not be dropped', err);
      }
    },
  };
}

interface WalletRemovalDeps {
  /** `chrome.storage.onChanged`. */
  onChanged: {
    addListener(listener: (changes: Record<string, unknown>, areaName: string) => void): void;
  };
  forgetRemovedWallets(): Promise<void>;
}

/** Looks after every change of the stored wallet whether one was removed. */
export function forgetWithWallets({ onChanged, forgetRemovedWallets }: WalletRemovalDeps): void {
  onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && 'persist:root' in changes) void forgetRemovedWallets();
  });
}
