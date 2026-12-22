import { BroadcastNotSentError, BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import { tellingSpends } from '@shared/cat21/after-broadcast';

import { createAgentUtxoCache } from './agent-utxo-cache';

/** A legacy transaction with one input, `11…11`:5, and one empty output. */
const RAW_TX = `0200000001${'11'.repeat(32)}0500000000ffffffff01${'00'.repeat(13)}`;

/** Reads the test answers by hand, sharing a running one as the address scan does. */
function setup() {
  const open: { answer(value: string): void; fail(): void }[] = [];
  let shared: Promise<string> | null = null;
  const read = vi.fn((_key: string) => {
    shared ??= new Promise<string>((resolve, reject) => {
      open.push({ answer: resolve, fail: () => reject(new Error('HTTP 503')) });
    }).finally(() => {
      shared = null;
    });
    return shared;
  });
  const cache = createAgentUtxoCache({ read, keyOf: key => key, now: () => 0 });
  /** Lets every settled promise run on. */
  async function settle() {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  async function readOnce(value: string) {
    const got = cache.get('a');
    await settle();
    open[open.length - 1].answer(value);
    return got;
  }
  return { cache, read, open, settle, readOnce };
}

describe('the agent coin read after a broadcast', () => {
  it.each([
    ['a sent transaction', () => Promise.resolve('txid'), 'sent'],
    [
      'an unclear outcome',
      () => Promise.reject(new BroadcastOutcomeUnknownError('no answer in time')),
      'unclear',
    ],
    [
      'a refusal by the node',
      () => Promise.reject(new Error('broadcast HTTP 400: dust')),
      'refused',
    ],
    ['a busy API that took nothing', () => Promise.reject(new BroadcastNotSentError(5)), 'refused'],
    ['an answer that broke off', () => Promise.reject(new TypeError('network error')), 'unclear'],
  ])('%s: %#', async (_label, send, outcome) => {
    const { cache, read, readOnce } = setup();
    await readOnce('before');
    const answer = send();
    const log: unknown[] = [];
    const passed = tellingSpends(
      () => {
        log.push('send');
        return answer;
      },
      {
        hold: attempt => {
          log.push(attempt);
          return Promise.resolve();
        },
        settle: (attempt, settled) => {
          log.push(attempt, settled);
          if (settled !== 'refused') cache.drop();
        },
      }
    )(RAW_TX);
    // The caller gets the answer or the very error of the broadcast.
    expect(await passed.catch((e: unknown) => e)).toBe(await answer.catch((e: unknown) => e));
    const attempt = { id: expect.any(String), outpoints: [`${'11'.repeat(32)}:5`] };
    expect(log).toEqual([attempt, 'send', attempt, outcome]);
    expect(log[2]).toBe(log[0]);
    const isDropped = outcome !== 'refused';
    if (isDropped) expect(await readOnce('after')).toBe('after');
    else expect(await cache.get('a')).toBe('before');
    expect(read).toHaveBeenCalledTimes(isDropped ? 2 : 1);
  });

  it('a read in flight at the drop does not put the old state back', async () => {
    const { cache, open, settle, readOnce } = setup();
    const early = cache.get('a');
    await settle();
    cache.drop();
    open[0].answer('before');
    expect(await early).toBe('before');
    expect(await readOnce('after')).toBe('after');
    expect(await cache.get('a')).toBe('after');
  });

  it('a read after the drop does not join a scan started before it', async () => {
    const { cache, read, open, settle } = setup();
    const early = cache.get('a');
    await settle();
    cache.drop();
    const late = cache.get('a');
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    open[0].answer('before');
    await early;
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    open[1].answer('after');
    expect(await late).toBe('after');
    expect(await cache.get('a')).toBe('after');
  });

  it('a failed old read does not fail the read after the drop', async () => {
    const { cache, open, settle } = setup();
    const early = cache.get('a').catch(() => 'failed');
    await settle();
    cache.drop();
    const late = cache.get('a');
    open[0].fail();
    expect(await early).toBe('failed');
    await settle();
    open[1].answer('after');
    expect(await late).toBe('after');
  });
});
