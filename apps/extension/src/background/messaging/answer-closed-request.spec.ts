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

import { answerClosedRequests, answerReturnedDocument } from './answer-closed-request';
import {
  askLockWith,
  dropUndelivered,
  dropUndeliveredOnLock,
  removalWaitMs,
} from './undelivered-answers';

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
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

  test('is answered at the next start by a browser that names no pages', async () => {
    const { getContexts: _, ContextType: __, ...runtime } = browser.chrome.runtime;
    vi.stubGlobal('chrome', { ...browser.chrome, runtime });
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    expect(await readRequestEnd(key)).toBe('gone');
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

  test('is rejected once more, and approved by nobody, when its page wrote its window too late', async () => {
    const written = Promise.withResolvers<void>();
    const { session } = browser.chrome.storage;
    const isWriting = vi.fn();
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      storage: {
        ...browser.chrome.storage,
        session: {
          ...session,
          async set(items: Record<string, unknown>) {
            isWriting();
            await written.promise;
            await session.set(items);
          },
        },
      },
    });
    const late = keepOwnWindowOfRequest(key);
    await vi.waitFor(() => expect(isWriting).toHaveBeenCalledTimes(1));
    // The locks of a page end with it, while its last write is still on its way.
    browser.endLocks();
    vi.stubGlobal('chrome', browser.chrome);
    browser.close();
    answerClosedRequests();
    await vi.waitFor(() => expect(browser.answers).toEqual(['rejected']));
    await vi.waitFor(() => expect(browser.stored()).toEqual([]));

    written.resolve();
    await late;
    expect(browser.stored()).toEqual([{ ...rejection, windowId: browser.windowId }]);
    browser.showIn(12);
    expect(await takeApproval(key, { kind: 'answer', response: 'approved' })).toBe('elsewhere');
    browser.stopBackground();
    answerClosedRequests();
    await vi.waitFor(() => expect(browser.stored()).toEqual([]));
    expect(browser.answers).toEqual(['rejected', 'rejected']);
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
    const tabs = { sendMessage, query: () => Promise.resolve([{ id: 3 }]) };
    vi.stubGlobal('chrome', { ...browser.chrome, tabs });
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

  test('hears the txid when the note of its page cannot be read any more', async () => {
    const asked = Promise.withResolvers<void>();
    const { fetch } = esploraTxFetch({ [api]: { [txid]: [] } });
    const isAsking = vi.fn();
    vi.stubGlobal('fetch', async (...request: Parameters<typeof fetch>) => {
      isAsking();
      await asked.promise;
      return fetch(...request);
    });
    answerClosedRequests();
    await keepRequest(key, { ...rejection, windowId: browser.windowId });
    const lookUp = { kind: 'look-up', bitcoinUrl: api, txid } as const;
    await keepAnswerOnClose(key, 'sending', { ...lookUp, found: 'found', unknown: 'not known' });
    browser.close();
    await vi.waitFor(() => expect(isAsking).toHaveBeenCalledTimes(1));
    await browser.chrome.storage.session.set({ [`request-note-${key}`]: 'unreadable' });
    asked.resolve();
    await vi.waitFor(() => expect(browser.answers).toEqual(['found']));
    await vi.waitFor(() => expect(browser.stored()).toEqual([]));
  });

  const own = 'from the page';
  test.each([
    ['is answered by its page only', { isDelivered: true, isListed: true }, []],
    ['hears a definite answer of its page', { isListed: true }, [own]],
    ['hears it also when the network has nothing', {}, [own]],
    ['hears the txid the page did not know', { isOutcomeUnknown: true, isListed: true }, ['found']],
    ['hears that the outcome is not known when nobody knows', { isOutcomeUnknown: true }, [own]],
  ])('%s', async (_, options, heard) => {
    const { isDelivered, isListed, isOutcomeUnknown } = {
      isDelivered: false,
      isListed: false,
      isOutcomeUnknown: false,
      ...options,
    };
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const asked = Promise.withResolvers<void>();
    const { fetch } = esploraTxFetch({ [api]: isListed ? { [txid]: [] } : {} });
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
    expect(await takeAnswer(key, own, { isOutcomeUnknown })).toBe(true);
    if (isDelivered) await answerDelivered(key);
    asked.resolve();
    // As long as the network is asked again and again.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(browser.stored()).toEqual([]);
    expect(browser.answers).toEqual(heard);
  });
});

describe('an answer for a page the person left', () => {
  const origin = 'https://site.example';
  const sent = { result: { txid: 'ab'.repeat(32) } };
  beforeEach(async () => {
    answerClosedRequests();
    await keepRequest(key, { ...rejection, origin, windowId: browser.windowId });
    browser.leaveSite();
  });

  test('waits without its request, and is given once the page is back', async () => {
    expect(await takeAnswer(key, sent)).toBe(true);
    browser.close();
    await settle();
    expect(browser.answers).toEqual([]);
    expect(await readRequestEnd(key)).toBe('gone');
    expect(browser.stored()).toEqual([
      { ...frame, origin, response: sent, keptAt: expect.any(Number) },
    ]);

    browser.returnToSite();
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual([sent]);
    expect(browser.stored()).toEqual([]);
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual([sent]);
  });

  test('is given while the window is open still, and the request stays answered', async () => {
    expect(await takeAnswer(key, sent)).toBe(true);
    browser.returnToSite();
    answerReturnedDocument(frame, 'https://other.example');
    answerReturnedDocument({ ...frame, documentId: 'ANOTHER' }, origin);
    await settle();
    expect(browser.answers).toEqual([]);
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual([sent]);
    expect(await readRequestEnd(key)).toBe('answered');
    browser.close();
    await settle();
    expect(browser.answers).toEqual([sent]);
    expect(browser.stored()).toEqual([]);
  });

  test('is given to no other document and no other origin', async () => {
    browser.close();
    await settle();
    browser.returnToSite();
    answerReturnedDocument({ ...frame, documentId: 'ANOTHER' }, origin);
    answerReturnedDocument(frame, 'https://other.example');
    await settle();
    expect(browser.answers).toEqual([]);
    expect(browser.stored()).toHaveLength(1);
  });

  test('stays when the page is left again before it is given', async () => {
    browser.close();
    await settle();
    answerReturnedDocument(frame, origin);
    await settle();
    // Ends the open messages, as a page does that is shown and left again.
    browser.leaveSite();
    await settle();
    expect(browser.stored()).toHaveLength(1);
    browser.returnToSite();
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    expect(browser.stored()).toEqual([]);
  });

  test('is given by the next start of the background', async () => {
    browser.close();
    await settle();
    browser.stopBackground();
    browser.returnToSite();
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    expect(browser.stored()).toEqual([]);
  });

  test('stays while the person goes on in the tab, again and again', async () => {
    expect(await takeAnswer(key, sent)).toBe(true);
    browser.close();
    await settle();
    for (let count = 0; count < 3; count++) {
      browser.goOnInTab();
      await settle();
    }
    expect(browser.stored()).toHaveLength(1);
    browser.returnToSite();
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual([sent]);
    expect(browser.stored()).toEqual([]);
  });

  test('stays while the person goes on in the tab, also when it could not be stored', async () => {
    browser.failWrites(1);
    browser.close();
    await settle();
    browser.goOnInTab();
    await settle();
    expect(browser.stored()).toHaveLength(1);
    browser.returnToSite();
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    expect(browser.stored()).toEqual([]);
  });

  test('stays while the browser does not say which tabs are open', async () => {
    expect(await takeAnswer(key, sent)).toBe(true);
    browser.close();
    await settle();
    browser.failTabs();
    browser.goOnInTab();
    await settle();
    expect(browser.stored()).toHaveLength(1);
    browser.returnToSite();
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual([sent]);
  });

  test('goes once the page is gone', async () => {
    browser.close();
    await settle();
    expect(browser.stored()).toHaveLength(1);
    browser.endSite();
    await settle();
    expect(browser.stored()).toEqual([]);
    expect(browser.answers).toEqual([]);
  });

  test('is given once the page is back when it could not be stored', async () => {
    browser.failWrites(1);
    browser.close();
    await settle();
    expect(browser.stored()).toHaveLength(1);
    browser.returnToSite();
    browser.stopBackground();
    browser.endLocks();
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    expect(browser.stored()).toEqual([]);
  });
});

describe('a window that closes after the wallet was locked', () => {
  const origin = 'https://site.example';
  const signed = { result: { hex: '70736274ff' } };
  const sent = { result: { txid: 'ab'.repeat(32) } };
  beforeEach(async () => {
    answerClosedRequests();
    await keepRequest(key, { ...rejection, origin, windowId: browser.windowId });
  });

  test.each([
    ['', () => browser.lock()],
    [', which nobody can read', () => askLockWith(() => Promise.reject(new Error('no storage')))],
  ])('stores no signature for a page that was left%s', async (_, lock) => {
    expect(await takeAnswer(key, signed)).toBe(true);
    lock();
    await dropUndeliveredOnLock();
    browser.leaveSite();
    browser.close();
    await settle();
    expect(browser.stored()).toEqual([]);
    browser.goOnInTab();
    browser.returnToSite();
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual([]);
  });

  test('gives the signature once to a page that is there', async () => {
    expect(await takeAnswer(key, signed)).toBe(true);
    browser.lock();
    await dropUndeliveredOnLock();
    expect(browser.answers).toEqual([]);
    browser.close();
    await settle();
    expect(browser.answers).toEqual([signed]);
    expect(browser.stored()).toEqual([]);
  });

  test('stores the txid for a page that was left', async () => {
    expect(await takeAnswer(key, sent)).toBe(true);
    browser.lock();
    await dropUndeliveredOnLock();
    browser.leaveSite();
    browser.close();
    await settle();
    expect(browser.stored()).toEqual([
      { ...frame, origin, response: sent, keptAt: expect.any(Number) },
    ]);
  });

  test('is told nothing any more after the wallet was removed', async () => {
    expect(await takeAnswer(key, sent)).toBe(true);
    browser.lock();
    await dropUndelivered();
    expect(browser.answers).toEqual([sent]);
    expect(browser.stored()).toEqual([]);
    browser.leaveSite();
    browser.close();
    await settle();
    expect(browser.stored()).toEqual([]);
    expect(browser.answers).toEqual([sent]);
  });
});

describe('a request whose window is closed and whose answer could not be stored', () => {
  const origin = 'https://site.example';
  const signed = { result: { hex: '70736274ff' } };
  const sent = { result: { txid: 'ab'.repeat(32) } };
  async function closeUnstored(response: unknown) {
    answerClosedRequests();
    await keepRequest(key, { ...rejection, origin, windowId: browser.windowId });
    expect(await takeAnswer(key, response)).toBe(true);
    browser.leaveSite();
    browser.failWrites(1);
    browser.close();
    await settle();
    expect(browser.stored()).toHaveLength(2);
    browser.lock();
  }

  test('goes with the lock of the wallet', async () => {
    await closeUnstored(signed);
    await dropUndeliveredOnLock();
    expect(browser.stored()).toEqual([]);
  });

  test('stays when the wallet is locked if a transaction was sent', async () => {
    await closeUnstored(sent);
    await dropUndeliveredOnLock();
    expect(browser.stored()).toHaveLength(2);
    browser.returnToSite();
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual([sent]);
    expect(browser.stored()).toEqual([]);
  });
});

test('an answer that is stored as the wallet is locked goes too', async () => {
  answerClosedRequests();
  await keepRequest(key, { ...rejection, windowId: browser.windowId });
  browser.leaveSite();
  const written = Promise.withResolvers<void>();
  const { session } = browser.chrome.storage;
  const set = session.set.bind(session);
  const isWriting = vi.spyOn(session, 'set').mockImplementation(async items => {
    await written.promise;
    await set(items);
  });
  browser.close();
  await vi.waitFor(() => expect(isWriting).toHaveBeenCalledTimes(1));
  browser.lock();
  const dropped = dropUndeliveredOnLock();
  await settle();
  written.resolve();
  await dropped;
  expect(browser.stored()).toEqual([]);
});

describe('a window that closed before the background heard of it, as the wallet is locked', () => {
  beforeEach(async () => {
    await keepRequest(key, { ...rejection, windowId: browser.windowId });
    browser.close();
    browser.lock();
  });

  test('gives its answer to a page that is there', async () => {
    await dropUndeliveredOnLock();
    expect(browser.answers).toEqual(['rejected']);
    expect(browser.stored()).toEqual([]);
  });

  test('gives none when another one was stored and sent for it', async () => {
    await browser.chrome.storage.session.set({
      [`undelivered-answer-${key}`]: { ...frame, response: 'sent', keptAt: Date.now() },
    });
    await dropUndeliveredOnLock();
    expect(browser.answers).toEqual([]);
    expect(browser.stored()).toEqual([]);
  });
});

test('a request that waits for the network stays when the wallet is locked', async () => {
  await keepRequest(key, { ...rejection, windowId: browser.windowId });
  const lookUp = { kind: 'look-up', bitcoinUrl: 'https://api.example/api', txid: 'ab' } as const;
  await keepAnswerOnClose(key, 'sending', { ...lookUp, found: 'found', unknown: 'not known' });
  browser.close();
  browser.lock();
  await dropUndeliveredOnLock();
  expect(browser.stored()).toHaveLength(2);
  expect(browser.answers).toEqual([]);
});

describe('a window a person closes after its wallet was changed', () => {
  beforeEach(async () => {
    await keepRequest(key, { ...rejection, windowId: browser.windowId });
  });

  test('gives its site the one rejection, and leaves the request of another window', async () => {
    await keepRequest('two', { ...rejection, response: 'other', windowId: 12 });
    answerClosedRequests();
    // The window of the other one is there still.
    vi.spyOn(browser.chrome.windows, 'getAll').mockResolvedValue([{ id: 12 }]);
    await settle();
    browser.close();
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    browser.showIn(12);
    expect(await readRequestEnd('two')).toBeNull();
  });

  test('gives nothing more once the end of the wallet gave it', async () => {
    answerClosedRequests();
    await settle();
    await dropUndelivered();
    expect(browser.answers).toEqual(['rejected']);
    browser.close();
    await settle();
    expect(browser.answers).toEqual(['rejected']);
  });
});

describe('a wallet that is removed', () => {
  const lookUp = { kind: 'look-up', bitcoinUrl: 'https://api.example/api', txid: 'ab' } as const;
  beforeEach(async () => {
    browser.lock();
    await keepRequest(key, { ...rejection, windowId: browser.windowId });
  });

  test.each<[string, () => Promise<unknown>, unknown[]]>([
    ['the rejection of an open request', () => Promise.resolve(), ['rejected']],
    [
      'that the outcome is not known while a transaction is being sent',
      () => keepAnswerOnClose(key, 'sending', { ...lookUp, found: 'found', unknown: 'not known' }),
      ['not known'],
    ],
    [
      'nothing more when the site has its answer',
      async () => {
        await takeAnswer(key, 'told');
        await answerDelivered(key);
      },
      [],
    ],
    [
      'the stored answer, and not the one of its request',
      () =>
        browser.chrome.storage.session.set({
          [`undelivered-answer-${key}`]: { ...frame, response: 'stored', keptAt: Date.now() },
        }),
      ['stored'],
    ],
  ])('gives a page that is there %s', async (_, prepare, heard) => {
    await prepare();
    await dropUndelivered();
    expect(browser.answers).toEqual(heard);
    expect(browser.stored()).toEqual([]);
    expect(await readRequestEnd(key)).toBe('gone');
  });

  test('gives the answer before it is deleted', async () => {
    const { tabs } = browser.chrome;
    let storedMeanwhile = -1;
    vi.spyOn(tabs, 'sendMessage').mockImplementation(async () => {
      await settle();
      storedMeanwhile = browser.stored().length;
    });
    await dropUndelivered();
    expect(storedMeanwhile).toBe(1);
    expect(browser.stored()).toEqual([]);
  });

  test('waits for a page that was left as long as set, and no longer', async () => {
    expect(removalWaitMs).toBe(1_000);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await keepRequest('two', { ...rejection, windowId: browser.windowId });
    await browser.chrome.storage.session.set({
      'undelivered-answer-three': { ...frame, response: 'stored', keptAt: Date.now() },
    });
    browser.leaveSite();
    const isDropped = vi.fn();
    void dropUndelivered().then(isDropped);
    await vi.advanceTimersByTimeAsync(removalWaitMs - 1);
    expect(isDropped).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(isDropped).toHaveBeenCalledTimes(1);
    expect(browser.stored()).toEqual([]);
  });

  /** What waits as the wallet is removed: an open request with its note, and a signature. */
  async function keepAll() {
    await keepAnswerOnClose(key, 'signed', { kind: 'answer', response: 'signed' });
    await browser.chrome.storage.session.set({
      'undelivered-answer-two': { ...frame, response: 'signature', keptAt: Date.now() },
    });
  }
  /** How often the removal reads and removes, so that each of these can fail. */
  const callsOfRemoval = { get: 7, remove: 2 };

  test('reads and removes as often as the tests below let fail', async () => {
    await keepAll();
    const { session } = browser.chrome.storage;
    const calls = { get: vi.spyOn(session, 'get'), remove: vi.spyOn(session, 'remove') };
    await dropUndelivered();
    expect({ get: calls.get.mock.calls.length, remove: calls.remove.mock.calls.length }).toEqual(
      callsOfRemoval
    );
  });

  test.each(
    (['get', 'remove'] as const).flatMap(step =>
      Array.from({ length: callsOfRemoval[step] }, (_, index) => [step, index + 1] as const)
    )
  )(
    'leaves nothing, and every page is told, when storage %s number %i fails',
    async (step, call) => {
      await keepAll();
      browser.failStorage(step, call);
      await dropUndelivered();
      expect(browser.stored()).toEqual([]);
      expect([...browser.answers].sort()).toEqual(['signature', 'signed']);
    }
  );

  test('ends a request that comes meanwhile, and its page is told', async () => {
    const { tabs } = browser.chrome;
    const { sendMessage } = tabs;
    vi.spyOn(tabs, 'sendMessage').mockImplementationOnce(async (...message) => {
      await keepRequest('late', { ...rejection, response: 'late', windowId: 12 });
      await sendMessage(...message);
    });
    await dropUndelivered();
    expect(browser.answers).toEqual(['rejected', 'late']);
    expect(browser.stored()).toEqual([]);
  });

  test('leaves nothing that cannot be read, and the rest of the session stays', async () => {
    await browser.chrome.storage.session.set({
      'open-request-unreadable': 1,
      'request-note-alone': 2,
      'undelivered-answer-unreadable': 3,
      other: 'stays',
    });
    await dropUndelivered();
    expect(browser.stored()).toEqual(['stays']);
  });
});

describe('a page that connects', () => {
  const origin = 'https://site.example';

  test('has the storage read once', async () => {
    await keepRequest(key, { ...rejection, origin, windowId: browser.windowId });
    const { session } = browser.chrome.storage;
    const read = vi.spyOn(session, 'get');
    answerReturnedDocument({ ...frame, documentId: 'ANOTHER' }, origin);
    await settle();
    expect(read.mock.calls).toEqual([[null]]);
  });
});

describe('a background that stopped once an answer was stored, with its request still there', () => {
  const origin = 'https://site.example';
  const request = { ...rejection, origin, windowId: 11 };
  const found = { result: { txid: 'ab'.repeat(32) } };
  beforeEach(async () => {
    await keepRequest(key, request);
    expect(await takeAnswer(key, 'not known', { isOutcomeUnknown: true })).toBe(true);
    browser.close();
    await browser.chrome.storage.session.set({
      [`undelivered-answer-${key}`]: { ...frame, origin, response: found, keptAt: Date.now() },
    });
  });

  test('gives the stored answer only at its next start', async () => {
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([found]);
    expect(browser.stored()).toEqual([]);
  });

  test.each([
    ['', request],
    [', whose window was not stored', { ...request, windowId: undefined }],
  ])('gives it only as the page connects%s', async (_, kept) => {
    await keepRequest(key, kept);
    // The page takes its time to say that it has the message.
    const { sendMessage } = browser.chrome.tabs;
    vi.stubGlobal('chrome', {
      ...browser.chrome,
      tabs: {
        async sendMessage(...message: Parameters<typeof sendMessage>) {
          await sendMessage(...message);
          await settle();
        },
      },
    });
    answerReturnedDocument(frame, origin);
    await vi.waitFor(() => expect(browser.stored()).toEqual([]));
    expect(browser.answers).toEqual([found]);
    expect(browser.stored()).toEqual([]);
  });

  test('removes the request while its page is left', async () => {
    browser.leaveSite();
    answerClosedRequests();
    await settle();
    expect(browser.answers).toEqual([]);
    expect(await readRequestEnd(key)).toBe('gone');
    expect(browser.stored()).toEqual([
      { ...frame, origin, response: found, keptAt: expect.any(Number) },
    ]);
  });
});

test('an answer that cannot be stored is given at once, and its request goes', async () => {
  answerClosedRequests();
  await keepRequest(key, { ...rejection, windowId: browser.windowId });
  browser.failWrites(1);
  browser.close();
  await settle();
  expect(browser.answers).toEqual(['rejected']);
  expect(browser.stored()).toEqual([]);
});

describe('an answer that cannot be stored, for a page that was left', () => {
  const origin = 'https://site.example';
  beforeEach(async () => {
    answerClosedRequests();
    await keepRequest(key, { ...rejection, origin, windowId: browser.windowId });
    browser.leaveSite();
    browser.failWrites(1);
    browser.close();
    await settle();
    expect(browser.answers).toEqual([]);
  });

  test('holds nobody who reads the request', async () => {
    browser.showIn(12);
    const end = await Promise.race([readRequestEnd(key), settle().then(() => 'waits')]);
    expect(end).toBe('elsewhere');
  });

  test('is given as the page connects again, with no new start of the background', async () => {
    browser.returnToSite();
    answerReturnedDocument(frame, origin);
    await settle();
    expect(browser.answers).toEqual(['rejected']);
    expect(browser.stored()).toEqual([]);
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
