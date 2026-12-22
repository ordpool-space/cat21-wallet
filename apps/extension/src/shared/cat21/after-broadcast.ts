import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';

/**
 * `send`, telling `onSpent` when its transaction went out, or may have: the
 * coins it spends are then no longer the account's. A clear refusal sent
 * nothing and tells nothing. The answer or error of `send` passes as it is.
 */
export function tellingSpends<T>(
  send: (rawHex: string) => Promise<T>,
  onSpent: () => void
): (rawHex: string) => Promise<T> {
  return async rawHex => {
    try {
      const sent = await send(rawHex);
      onSpent();
      return sent;
    } catch (err) {
      if (err instanceof BroadcastOutcomeUnknownError) onSpent();
      throw err;
    }
  };
}
