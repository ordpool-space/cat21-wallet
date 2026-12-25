import { createContext, useContext } from 'react';

// HACK -- Cat21: see `keep`.
export interface KeptMessage {
  message: string;
  /** The transaction it is about, and each one that takes its place. */
  txids: readonly string[];
  /**
   * The wallet, account and network of a send whose result this is (`shownWallet`). It stays
   * over a lock and over a change of the account or the network.
   */
  sentFrom?: string;
}

interface ToastContextProps {
  error(message: string): void;
  info(message: string): void;
  success(message: string): void;
  promise(promise: Promise<any>, msgs: { success: string; error: string }): Promise<any>;
  /** HACK -- Cat21: shows a message about a transaction until the person closes it. */
  keep(kept: KeptMessage): void;
  /** HACK -- Cat21: ends what is shown about this transaction. */
  endKept(txid: string): void;
  /** HACK -- Cat21: ends all that is shown that way. */
  closeKept(): void;
  /** HACK -- Cat21: ends all but the results of sends. */
  closeOthers(): void;
  /** HACK -- Cat21: what is shown that way. */
  kept: readonly KeptMessage[];
}
export const ToastContext = createContext<ToastContextProps | null>(null);

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used within ToastsProvider');
  return context;
}
