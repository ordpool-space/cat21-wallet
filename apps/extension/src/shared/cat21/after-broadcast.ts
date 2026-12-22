import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';

import { type SpendOutcome, outpointsSpentBy } from './spent-outpoints';

/**
 * `send`, telling `onSpent` which coins its transaction spends when it went
 * out, or may have: they are then no longer the account's. The answer waits
 * until `onSpent` is done. A clear refusal sent nothing and tells nothing. The
 * answer or error of `send` passes as it is. Bytes that are no transaction
 * throw before anything is sent.
 */
export function tellingSpends<T>(
  send: (rawHex: string) => Promise<T>,
  onSpent: (outpoints: string[], outcome: SpendOutcome) => void | Promise<void>
): (rawHex: string) => Promise<T> {
  return async rawHex => {
    const outpoints = outpointsSpentBy(rawHex);
    let sent: T;
    try {
      sent = await send(rawHex);
    } catch (err) {
      if (err instanceof BroadcastOutcomeUnknownError) await onSpent(outpoints, 'unclear');
      throw err;
    }
    await onSpent(outpoints, 'sent');
    return sent;
  };
}
