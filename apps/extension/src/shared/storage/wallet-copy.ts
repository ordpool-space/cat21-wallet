/**
 * The second copy of the stored wallet, in a database of its own (IndexedDB). It holds the
 * encrypted Secret Key and what opens it with the password, nothing decrypted, and no
 * address, public key, site or limit. A Ledger has no Secret Key here, so it has no copy.
 *
 * The copy is read and written only in a step of `wallet-of-window.ts`, inside its lock. A
 * change goes in one order: the copy is emptied, the stored wallet changes, the new copy is
 * made. So no copy under an older password is left once the wallet has a new one. The name of
 * the wallet before is on the list of the copy only from the last step on: a list that names
 * the stored wallet would stop the next start.
 */

/** One encrypted Secret Key, as the slice `softwareKeys` holds it. */
interface CopiedKey {
  /** The fingerprint of the wallet. */
  id: string;
  encryptedSecretKey: string;
}

/** What `walletIdOf` names a wallet by, so the copy has the name of the wallet it is of. */
interface CopiedWallet {
  /** A key without one is opened with the password alone. */
  salt?: string;
  keys: readonly CopiedKey[];
}

/**
 * The names (`walletIdOf`) of the wallets that are gone: removed, replaced, or stored anew
 * under another password. A name comes on the list in the write that puts another wallet in the
 * place of that one, or, for a removal, in the write right after the deletion. So it never stands
 * beside the stored wallet it names, and the list only grows. Never the name of a Ledger: all
 * of them share one. The local storage has the list too, and both places get both lists at
 * every start and before every emptying.
 */
export type GoneWallets = readonly string[];

export interface CopyRecord {
  /** The layout of the record. A higher number is of a newer version of the wallet. */
  version: 1;
  /** `null` once it is emptied. Its name is worked out from it and stored nowhere. */
  wallet: CopiedWallet | null;
  gone: GoneWallets;
}

type ReadCopy =
  | { is: 'none' }
  | { is: 'record'; record: CopyRecord }
  | { is: 'newer' }
  /**
   * Of the layout of today, and it or only its list cannot be read. `content` is all of it, to
   * put aside, and `id` names the wallet that can still be read in it.
   */
  | { is: 'unreadable'; content: unknown; id: string | null };

/** What a call may take out. It fails, and changes nothing, when anything else is there. */
interface MayTake {
  wallets: readonly string[];
  /** Once it is put aside, or for a removal a person confirmed. */
  isUnreadableToo: boolean;
}

/**
 * Every call ends in time. A write that does not is taken back, so it never lands later. Each
 * looks at what is there in its own transaction, which has the strictest durability there is.
 * A record of a newer version is never written over and never deleted.
 */
export interface WalletCopy {
  /** Fails when the database gives no answer. */
  read(): Promise<ReadCopy>;
  /** Answers once the record was read back. */
  write(record: CopyRecord, mayTake: MayTake): Promise<void>;
  /**
   * Answers once it read back that no wallet is there. When the wallet cannot be taken out,
   * the whole database is deleted, with the list, which the local storage has.
   */
  empty(gone: GoneWallets, mayTake: MayTake): Promise<void>;
}
