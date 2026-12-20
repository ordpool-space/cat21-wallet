/* HACK -- Cat21: what the active account can pay from, as the send form it
   opens from shows it. */

/** The active account's row in the recipient list, in the send form's states. */
export type ActiveSendBalanceView =
  | { state: 'scanning' }
  | { state: 'checking' }
  | { state: 'failed'; reason: string; isRetrying: boolean; retry(): void }
  | { state: 'unchecked'; unchecked: readonly { cause: string }[] }
  | { state: 'known'; sats: number };
