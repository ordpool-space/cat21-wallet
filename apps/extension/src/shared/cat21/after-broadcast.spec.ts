import {
  BroadcastNotSentError,
  BroadcastOutcomeUnknownError,
  broadcastVia,
} from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import { isTurnedDown, outcomeOfFailure } from './after-broadcast';

/** A legacy transaction with one input, `11...11`:5, and one empty output. */
const RAW_TX = `0200000001${'11'.repeat(32)}0500000000ffffffff01${'00'.repeat(13)}`;

/** The error ordpool-sdk makes of a server's answer. */
async function failureOf(status: number, body: string): Promise<Error> {
  try {
    await broadcastVia(() => Promise.resolve(new Response(body, { status })))(RAW_TX);
  } catch (err) {
    if (err instanceof Error) return err;
  }
  throw new Error('the broadcast went through');
}
function nodeSays(code: number, message: string): string {
  return `sendrawtransaction RPC error: ${JSON.stringify({ code, message })}`;
}

describe('what a failed broadcast says about its coins', () => {
  it.each([
    ['min relay fee not met, 11 < 14', -26],
    ['mempool min fee not met, 11 < 14', -26],
    ['too-long-mempool-chain', -26],
    ['Fee exceeds maximum configured by user (e.g. -maxtxfee, maxfeerate)', -25],
    ['bad-txns-nonstandard-inputs', -26],
    ['dust', -26],
    ['non-final', -26],
    ['non-BIP68-final', -26],
    ['mempool-script-verify-flag-failed (Signature must be zero)', -26],
    ['mandatory-script-verify-flag-failed (Signature must be zero)', -26],
  ])('the node turned the transaction itself down: %s', async (message, code) => {
    expect(outcomeOfFailure(await failureOf(400, nodeSays(code, message)))).toBe('refused');
  });

  it('the server forwarded nothing', () => {
    expect(outcomeOfFailure(new BroadcastNotSentError(3))).toBe('refused');
  });

  it.each([
    ['Transaction outputs already in utxo set', -27],
    ['txn-already-in-mempool', -26],
    ['txn-already-known', -26],
  ])('it is out already: %s', async (message, code) => {
    expect(outcomeOfFailure(await failureOf(400, nodeSays(code, message)))).toBe('sent');
  });

  it.each([
    ['bad-txns-inputs-missingorspent', -25],
    ['txn-mempool-conflict', -26],
    ['bip125-replacement-disallowed', -26],
    ['insufficient fee, rejecting replacement', -26],
    ['a reason nobody has heard of', -26],
  ])('another transaction may hold the coin: %s', async (message, code) => {
    expect(outcomeOfFailure(await failureOf(400, nodeSays(code, message)))).toBe('unclear');
  });

  it('electrs ended while it waited for the node (ordpool-electrs 9267405c, src/errors.rs)', async () => {
    const failure = await failureOf(400, 'Interruption by external signal');
    expect(outcomeOfFailure(failure)).toBe('unclear');
  });

  it.each([
    ['408', 408, 'min relay fee not met'],
    ['429', 429, 'min relay fee not met'],
    ['502', 502, 'min relay fee not met'],
    ['upstream timeout', 400, 'upstream timeout'],
    ['no text', 400, ''],
  ])('no answer of the node: %s', async (_label, status, body) => {
    expect(outcomeOfFailure(await failureOf(status, body))).toBe('unclear');
  });

  it('no answer at all', () => {
    expect(outcomeOfFailure(new BroadcastOutcomeUnknownError('broadcast request failed'))).toBe(
      'unclear'
    );
    expect(outcomeOfFailure('min relay fee not met')).toBe('unclear');
  });
});

describe('whether the transaction was surely not taken', () => {
  it.each([
    ['min relay fee not met, 11 < 14', 400],
    ['insufficient fee, rejecting replacement', 400],
  ])('yes: %s', async (message, status) => {
    expect(isTurnedDown(await failureOf(status, nodeSays(-26, message)))).toBe(true);
  });

  it.each([
    ['ETIMEDOUT', 400],
    ['load failed', 400],
    ['request rejected', 400],
    ['a reason nobody has heard of', 400],
    // Also the node's answer to a transaction that is in a block by now.
    ['bad-txns-inputs-missingorspent', 400],
    ['too many requests', 429],
    ['forbidden', 403],
  ])('nobody can tell: %s', async (message, status) => {
    expect(isTurnedDown(await failureOf(status, message))).toBe(false);
  });
});

it('a reason this wallet has no place for counts as unclear', async () => {
  vi.resetModules();
  vi.doMock('ordpool-sdk/core', async importOriginal => ({
    ...(await importOriginal<typeof import('ordpool-sdk/core')>()),
    describeTxFailure: () => ({ code: 'a-later-reason', userMessage: '' }),
  }));
  const later = await import('./after-broadcast');
  expect(later.outcomeOfFailure(new Error('broadcast HTTP 400: dust'))).toBe('unclear');
  vi.doUnmock('ordpool-sdk/core');
  // It loads the modules anew, which takes its time on a slow machine.
}, 30_000);
