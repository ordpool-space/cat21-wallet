// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resultText } from '@shared/cat21/outcome-unknown';

import { ToastsProvider } from './toasts-provider';
import { type KeptMessage, useToast } from './use-toast';

const log = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('@shared/logger', async original => ({ ...(await original<object>()), logger: log }));

const txid = 'ab'.repeat(32);
const otherTxid = 'cd'.repeat(32);
const sentFrom = 'ef'.repeat(32);
const unknown = { message: resultText.unknown, txids: [txid], sentFrom };
const sent = { message: resultText.sent, txids: [otherTxid], sentFrom };
const failed = { message: resultText.failed, txids: [], sentFrom };
const stored = { result: 'unknown', txids: [txid], sentFrom };
const key = 'cat21-kept-messages';

/** A window that is loaded, or loaded again. */
function openWindow() {
  cleanup();
  return renderHook(() => useToast(), { wrapper: ToastsProvider }).result;
}
function windowWith(...messages: KeptMessage[]) {
  const shown = openWindow();
  act(() => messages.forEach(message => shown.current.keep(message)));
  return shown;
}

beforeEach(() => {
  window.sessionStorage.clear();
  log.error.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the messages that stay', () => {
  it('are the same after the window is loaded again', () => {
    windowWith(unknown, sent, failed, failed);
    expect(openWindow().current.kept).toEqual([unknown, sent, failed, failed]);
  });

  it('are stored without a word: the result, the transactions and the hash alone', () => {
    windowWith(unknown, failed);
    expect(Object.entries({ ...window.sessionStorage })).toEqual([
      [key, JSON.stringify([stored, { result: 'failed', txids: [], sentFrom }])],
    ]);
  });

  it('end in the storage as they end on the page', () => {
    const shown = windowWith(unknown, sent);
    act(() => shown.current.endKept(txid));
    expect(openWindow().current.kept).toEqual([sent]);
    const again = windowWith(unknown);
    act(() => again.current.closeKept());
    expect(window.sessionStorage).toHaveLength(0);
    expect(openWindow().current.kept).toEqual([]);
  });

  it('are read one by one, so a damaged one takes no other with it', () => {
    const damaged = [
      null,
      'unknown',
      [stored],
      { ...stored, result: 'paid' },
      { ...stored, result: undefined },
      { ...stored, txids: txid },
      { ...stored, txids: [`${txid}0`] },
      { ...stored, txids: [txid, 7] },
      { ...stored, sentFrom: 'the wallet' },
      { ...stored, sentFrom: undefined },
    ];
    window.sessionStorage.setItem(key, JSON.stringify([...damaged, stored]));
    expect(openWindow().current.kept).toEqual([unknown]);
    expect(log.error).not.toHaveBeenCalled();
  });

  it.each(['{}', '7', 'null'])('are none when %s is stored', text => {
    window.sessionStorage.setItem(key, text);
    expect(openWindow().current.kept).toEqual([]);
  });

  it('are none when the storage has no JSON, which the log tells without its text', () => {
    window.sessionStorage.setItem(key, `[${txid}`);
    expect(openWindow().current.kept).toEqual([]);
    expect(log.error.mock.calls).toEqual([
      ['The messages that stay could not be read', { error: 'SyntaxError' }],
    ]);
  });

  it('stand there all the same when the storage cannot be read or written', () => {
    function refuse(): never {
      throw new DOMException(`no room for ${txid}`, 'QuotaExceededError');
    }
    const storage = Object.getPrototypeOf(window.sessionStorage);
    vi.spyOn(storage, 'getItem').mockImplementation(refuse);
    vi.spyOn(storage, 'setItem').mockImplementation(refuse);
    const shown = windowWith(unknown);
    act(() => shown.current.keep(sent));
    expect(shown.current.kept).toEqual([unknown, sent]);
    expect(log.error.mock.calls).toEqual([
      ['The messages that stay could not be read', { error: 'QuotaExceededError' }],
      ['The messages that stay could not be stored', { error: 'QuotaExceededError' }],
      ['The messages that stay could not be stored', { error: 'QuotaExceededError' }],
    ]);
  });
});
