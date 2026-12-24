/** Why the service worker sent nothing. */
export const SEND_REFUSALS = [
  'coin-already-spent',
  'coin-maybe-spent',
  'coin-free-soon',
  'spent-coins-unreadable',
  'locked',
  'account-changed',
  'wallet-changed',
  'network-changed',
  'storage-failed',
  'network-unknown',
  'transaction-unreadable',
  'replaced-confirmed',
  'limits-changed',
] as const;

export type SendRefusal = (typeof SEND_REFUSALS)[number];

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

const START_AGAIN = 'Start again.';

/**
 * The refusal of a transaction a site asked for, as its window tells it: the
 * signature is of no use any more, and only the site can ask for another one.
 */
export function refusalForSite(err: unknown): unknown {
  return err instanceof SendRefusedError && err.message.endsWith(START_AGAIN)
    ? new Error(err.message.replace(START_AGAIN, 'Start the request again from the site.'), {
        cause: err,
      })
    : err;
}

function toldWithOutcome(err: unknown, outcome: string): string {
  const told = refusalForSite(err);
  if (!(told instanceof Error)) return '';
  return err instanceof SendRefusedError
    ? told.message.replace('nothing was sent', outcome)
    : told.message;
}

/** What a page says when a request is refused before a signature is made. */
export function signingFailure(err: unknown): string {
  return toldWithOutcome(err, 'nothing was signed');
}

/**
 * What a page says when a request for a signature fails after Confirm. Only a signature
 * that was made is refused with a `SendRefusedError` there, and it is dropped.
 */
export function signatureNotGiven(err: unknown): string {
  return toldWithOutcome(err, 'the website got no signature');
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
      return 'The wallet could not check which coins are already spent, so nothing was sent. Try again in a moment.';
    case 'locked':
      return 'The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.';
    case 'account-changed':
      return 'The wallet is on another account now, so nothing was sent. Start again.';
    case 'wallet-changed':
      return 'Your wallet was changed in another window, so nothing was sent.';
    case 'network-changed':
      return 'The wallet is on another network now, so nothing was sent. Start again.';
    case 'storage-failed':
      return 'The wallet could not read its own state, so nothing was sent.';
    case 'network-unknown':
      return 'The wallet does not know this network, so nothing was sent.';
    case 'transaction-unreadable':
      return 'The transaction could not be read, so nothing was sent.';
    case 'replaced-confirmed':
      return 'The earlier transaction is already in a block and can no longer be replaced, so nothing was sent.';
    // For an agent's own transaction alone: what a person confirms is not asked about.
    case 'limits-changed':
      return 'The limits for agents were changed or turned off after this was signed, or could not be read, so nothing was sent.';
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}
