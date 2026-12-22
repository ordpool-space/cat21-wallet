import { esploraTxFetch } from '@tests/unit/esplora-tx-fetch';
import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  answerDelivered,
  keepAnswerOnClose,
  keepOwnWindowOfRequest,
  keepRequest,
  keepWindowOfRequest,
  readRequestEnd,
  requestKeyParam,
  takeAnswer,
  takeApproval,
} from '@shared/messaging/answer-on-window-close';

import { answerClosedRequests } from './answer-closed-request';

const key = 'one';
const frame = { documentId: 'DOC', tabId: 7 };
const rejection = { frame, response: 'rejected', ifUnreadable: 'unknown' };
const address = `chrome-extension://ext/popup.html#/sign-psbt?${requestKeyParam}=${key}&requestId=r`;
const unlockAddress = 'chrome-extension://ext/popup.html#/unlock';

let browser: ReturnType<typeof requestWindow>;
beforeEach(() => {
  browser = requestWindow();
  vi.stubGlobal('chrome', browser.chrome);
});
afterEach(() => vi.unstubAllGlobals());

function settle() {
  return new Promise(resolve => setTimeout(resolve));
}

describe('a request whose window a stopped background did not store', () => {
  beforeEach(() => keepRequest(key, rejection));

  test('is answered at the next start when its window is gone', async () => {
    browser.showPages(address);
    browser.close();
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    expect(browser.stored()).toEqual([]);
  });

  test('is answered at the next start when the open window shows something else', async () => {
    browser.showPages(unlockAddress);
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    expect(await readRequestEnd(key)).toBe('gone');
  });

  test('stays open while a window shows it, and is answered when that closes', async () => {
    browser.showPages(unlockAddress, address);
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([]);
    expect(await readRequestEnd(key)).toBeNull();
    browser.showIn(12);
    expect(await readRequestEnd(key)).toBe('elsewhere');
    browser.close();
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    expect(browser.stored()).toEqual([]);
  });

  test('stays open behind the unlock page, once its page kept the window', async () => {
    await keepOwnWindowOfRequest(key);
    browser.showPages(unlockAddress);
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([]);
    browser.close();
    await settle();
    expect(browser.answers).toEqual(['rejected']);
  });

  test('stays open when its page keeps the window while the open ones are read', async () => {
    const read = Promise.withResolvers<void>();
    const { runtime } = browser.chrome;
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      runtime: {
        ...runtime,
        async getContexts() {
          await read.promise;
          return runtime.getContexts();
        },
      },
    });
    answerClosedRequests();
    await settle();
    await keepOwnWindowOfRequest(key);
    read.resolve();
    await settle();
    expect(browser.answers).toEqual([]);
  });

  test('is told what its page kept', async () => {
    await keepAnswerOnClose(key, 'refused', { kind: 'answer', response: 'refused' });
    browser.close();
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual(['refused']);
  });
});

describe('a closed request whose site is gone', () => {
  test.each([
    ['rejects', () => Promise.reject(new Error('No document'))],
    [
      'throws',
      () => {
        throw new Error('No document');
      },
    ],
  ])('is removed when the message to it %s', async (_, sendMessage) => {
    vi.stubGlobal('chrome', { ...browser.chrome, tabs: { sendMessage } });
    await keepRequest(key, { ...rejection, windowId: browser.windowId });
    browser.close();
    answerClosedRequests();
    await settle();
    expect(browser.stored()).toEqual([]);
  });
});

describe('a note at the start of the background', () => {
  const note = `request-note-${key}`;
  const kept = {
    stage: 'approved',
    answer: { kind: 'answer', response: 'approved' },
    windowId: 11,
  };

  test('is removed when no request belongs to it', async () => {
    await browser.chrome.storage.session.set({ [note]: kept, 'another-entry': 'stays' });
    answerClosedRequests();
    await settle();
    expect(browser.stored()).toEqual(['stays']);
    expect(browser.answers).toEqual([]);
  });

  test('stays with its request', async () => {
    await keepRequest(key, rejection);
    await keepWindowOfRequest(key, browser.windowId);
    await takeApproval(key, { kind: 'answer', response: 'approved' });
    answerClosedRequests();
    await settle();
    expect(await readRequestEnd(key)).toBe('approved');
    browser.close();
    await settle();
    expect(browser.answers).toEqual(['approved']);
  });
});

describe('a request whose page answers while the network is asked', () => {
  const api = 'https://api.example/api';
  const txid = 'ab'.repeat(32);

  test.each([
    ['is answered by its page only', true, []],
    ['hears the answer of its page when that was not delivered', false, ['from the page']],
  ])('%s', async (_, isDelivered, heard) => {
    const asked = Promise.withResolvers<void>();
    const { fetch } = esploraTxFetch({ [api]: { [txid]: [] } });
    const isAsking = vi.fn();
    vi.stubGlobal('fetch', async (...request: Parameters<typeof fetch>) => {
      isAsking();
      await asked.promise;
      return fetch(...request);
    });
    answerClosedRequests();
    await keepRequest(key, rejection);
    await keepWindowOfRequest(key, browser.windowId);
    await keepAnswerOnClose(key, 'sending', {
      kind: 'look-up',
      bitcoinUrl: api,
      txid,
      found: 'found',
      unknown: 'not known',
    });
    browser.close();
    await vi.waitFor(() => expect(isAsking).toHaveBeenCalledTimes(1));
    expect(await takeAnswer(key, 'from the page')).toBe(true);
    if (isDelivered) await answerDelivered(key);
    asked.resolve();
    await vi.waitFor(() => expect(browser.stored()).toEqual([]));
    await settle();
    expect(browser.answers).toEqual(heard);
  });
});

describe('an answer the background gives', () => {
  test('stays kept until the site has it', async () => {
    await keepRequest(key, { ...rejection, windowId: browser.windowId });
    browser.close();
    browser.loseMessages(1);
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([]);
    expect(browser.stored()).toHaveLength(1);
  });
});
