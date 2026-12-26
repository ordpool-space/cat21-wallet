import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { InternalMethods } from '@shared/message-types';

import { askToEndWalletUse, askToRemoveDamagedWallet, askToRemoveWallet } from './ask-worker';

/**
 * @test-kind unit
 * Real:   what a window asks the service worker for its wallet, and how it reads the answer
 * Faked:  the message to the worker, the clock
 * Proves: only the worker's own "done" counts as done
 */
const send = vi.hoisted(() => vi.fn<(message: unknown) => Promise<unknown>>());
vi.mock('@shared/messages', () => ({ sendMessage: send }));

// Without a return: vitest calls a function that a hook returns, and waits for it.
beforeEach(() => {
  send.mockReset();
});
afterEach(() => vi.useRealTimers());

it.each([
  [askToRemoveWallet, InternalMethods.RemoveWallet],
  [askToEndWalletUse, InternalMethods.EndWalletUse],
])('names the wallet of the window, and ends with the worker', async (ask, method) => {
  send.mockResolvedValue({ result: 'done' });
  await expect(ask('one')).resolves.toBeUndefined();
  expect(send.mock.calls).toEqual([[{ method, payload: { walletId: 'one' } }]]);
});

it('names no wallet for a damaged one, and ends with the worker', async () => {
  send.mockResolvedValue({ result: 'done' });
  await expect(askToRemoveDamagedWallet()).resolves.toBeUndefined();
  expect(send.mock.calls).toEqual([[{ method: InternalMethods.RemoveDamagedWallet }]]);
  send.mockResolvedValue({ result: 'refused', refusal: 'changed' });
  await expect(askToRemoveDamagedWallet()).rejects.toMatchObject({ refusal: 'changed' });
});

it('says why the worker refused', async () => {
  send.mockResolvedValue({ result: 'refused', refusal: 'changed' });
  await expect(askToRemoveWallet('one')).rejects.toMatchObject({ refusal: 'changed' });
});

it.each([
  ['nothing', undefined],
  ['something else', { result: 'yes' }],
  ['a reason it does not know', { result: 'refused', refusal: 'later' }],
])('does not count %s as done', async (_, answer) => {
  send.mockResolvedValue(answer);
  await expect(askToRemoveWallet('one')).rejects.toMatchObject({ refusal: 'unknown' });
});

it('does not count a message that did not arrive as done', async () => {
  send.mockRejectedValue(new Error('Could not establish connection.'));
  await expect(askToRemoveWallet('one')).rejects.toMatchObject({ refusal: 'unknown' });
});

it('ends when the worker never answers', async () => {
  vi.useFakeTimers();
  send.mockReturnValue(new Promise(() => undefined));
  const asked = expect(askToRemoveWallet('one')).rejects.toMatchObject({ refusal: 'unknown' });
  await vi.advanceTimersByTimeAsync(12_000);
  await asked;
});
