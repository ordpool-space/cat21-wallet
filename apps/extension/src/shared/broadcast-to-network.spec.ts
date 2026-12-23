import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import { NoServerError } from '@leather.io/models';

import { broadcastToNetwork, notSentToUnlistedServer } from './broadcast-to-network';
import { ServerRefusedError } from './server-guard';

const txid = 'ab'.repeat(32);

describe('a transaction sent to the network', () => {
  it('gives the txid of the answer', async () => {
    const posted: string[] = [];
    const send = broadcastToNetwork(raw => {
      posted.push(raw);
      return Promise.resolve(new Response(txid));
    });
    expect(await send('0200')).toBe(txid);
    expect(posted).toEqual(['0200']);
  });

  it.each([
    new ServerRefusedError('https://example.org/api/tx'),
    new NoServerError('bitcoin-api', 'testnet4'),
  ])('is certainly not sent when the wallet does not ask the server: %s', async refusal => {
    const post = vi.fn(() => Promise.reject(refusal));
    await expect(broadcastToNetwork(post)('0200')).rejects.toMatchObject({
      message: notSentToUnlistedServer,
      cause: refusal,
    });
    // The refusal is about this one attempt, and no other went before it.
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('may have been sent when the request failed on its way', async () => {
    const post = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(broadcastToNetwork(post)('0200')).rejects.toBeInstanceOf(
      BroadcastOutcomeUnknownError
    );
    expect(post).toHaveBeenCalledTimes(1);
  });
});
