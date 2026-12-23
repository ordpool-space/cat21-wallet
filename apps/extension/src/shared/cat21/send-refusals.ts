/** Why the service worker sent nothing. */
export type SendRefusal =
  | 'coin-already-spent'
  | 'coin-maybe-spent'
  | 'coin-free-soon'
  | 'spent-coins-unreadable'
  | 'locked'
  | 'account-changed'
  | 'network-changed'
  | 'storage-failed'
  | 'network-unknown'
  | 'transaction-unreadable'
  | 'replaced-confirmed';

/** The wallet did not send the transaction. Its message is what a person or an agent reads. */
export class SendRefusedError extends Error {
  constructor(
    public readonly reason: SendRefusal,
    options?: { cause: unknown }
  ) {
    super(textOf(reason), options);
    this.name = 'SendRefusedError';
  }
}

function textOf(reason: SendRefusal): string {
  switch (reason) {
    case 'coin-already-spent':
      return 'This coin is used by a transaction that is still waiting for a block, so nothing was sent. Try again once it is confirmed.';
    case 'coin-maybe-spent':
      return 'This coin may already be used by an earlier transaction, so nothing was sent. Try again in about 10 minutes.';
    case 'coin-free-soon':
      return 'This coin may already be used by an earlier transaction, so nothing was sent. Try again in about 2 minutes.';
    case 'spent-coins-unreadable':
      return 'The wallet could not check which coins are already spent, so nothing was sent.';
    case 'locked':
      return 'The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.';
    case 'account-changed':
      return 'The wallet is on another account now, so nothing was sent.';
    case 'network-changed':
      return 'The wallet is on another network now, so nothing was sent.';
    case 'storage-failed':
      return 'The wallet could not read its own state, so nothing was sent.';
    case 'network-unknown':
      return 'The wallet does not know this network, so nothing was sent.';
    case 'transaction-unreadable':
      return 'The transaction could not be read, so nothing was sent.';
    case 'replaced-confirmed':
      return 'The earlier transaction is already in a block and can no longer be replaced, so nothing was sent.';
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}
