import { broadcastVia } from 'ordpool-sdk/core';

import { NoServerError } from '@leather.io/models';

import { ServerRefusedError } from './server-guard';

/**
 * What the person reads. It speaks of this one attempt: an earlier one with the
 * same transaction can have reached another server.
 * @knipignore -- also read by the specs, which knip does not scan.
 */
// ts-unused-exports:disable-next-line
export const notSentToUnlistedServer =
  "This server is not on the wallet's list, so nothing was sent to it.";

/**
 * ordpool-sdk's `broadcastVia` over `post`, the wallet's `POST /tx`. It reads
 * every failed request as one that may have been sent. A server the wallet
 * does not ask is refused before the transaction leaves, so that one is
 * certain, and the error says so, with the refusal as its cause.
 */
export function broadcastToNetwork(post: (rawHex: string) => Promise<Response>) {
  return async (rawHex: string) => {
    let refusal: Error | null = null;
    const send = broadcastVia(async raw => {
      try {
        return await post(raw);
      } catch (error) {
        if (error instanceof ServerRefusedError || error instanceof NoServerError)
          refusal = new Error(notSentToUnlistedServer, { cause: error });
        throw error;
      }
    });
    try {
      return await send(rawHex);
    } catch (error) {
      throw refusal ?? error;
    }
  };
}
