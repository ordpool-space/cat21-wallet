import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  dropUndelivered,
  dropUndeliveredOnLock,
  giveUndelivered,
  giveUndeliveredOf,
  giveUndeliveredTo,
  keepUndelivered,
  undeliveredLimit,
  undeliveredMs,
} from './undelivered-answers';

const frame = { documentId: 'DOC', tabId: 7 };
const origin = 'https://site.example';
const refusal = { error: { code: 4001, message: 'no' } };
const notSent = { error: { code: 4002, message: 'no', data: { responseBody: 'min relay fee' } } };
const sent = { result: { txid: 'ab' } };
const outcomeUnknown = {
  error: { code: -32603, message: 'It is not known whether the transaction was sent.' },
};
const notKnown = { error: { code: -32603, message: 'not known', data: { txid: 'cd' } } };

let browser: ReturnType<typeof requestWindow>;
beforeEach(() => {
  browser = requestWindow();
  vi.stubGlobal('chrome', browser.chrome);
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('the wallet counts as locked until the background said how to ask', async () => {
  vi.resetModules();
  const { isUnlocked } = await import('./undelivered-answers');
  expect(await isUnlocked()).toBe(false);
});

async function keep(name: string, response: object) {
  await keepUndelivered(name, { ...frame, origin, response: { ...response, id: name } });
  vi.advanceTimersByTime(1);
}
async function fill(response: object, count: number, name: string) {
  for (let index = 0; index < count; index++) await keep(`${name}${index}`, response);
}
/** A page connects, as the browser names it. */
async function connect(documentId: string, from: string) {
  const stored = await browser.chrome.storage.session.get(null);
  await giveUndeliveredTo({ documentId, tabId: 7 }, from, stored);
}
function keptIds() {
  return browser.stored().map(entry => Reflect.get(Object(entry), 'response').id);
}
function settle() {
  return new Promise(resolve => setTimeout(resolve));
}
/** The ids of what the page gets. */
async function given() {
  browser.returnToSite();
  await connect(frame.documentId, origin);
  return browser.answers.map(answer => Reflect.get(Object(answer), 'id'));
}

describe('the answers kept for pages that were left', () => {
  beforeEach(() => browser.leaveSite());

  test('are as many as the limit, and all are given', async () => {
    await fill(refusal, undeliveredLimit, 'refusal');
    expect(await given()).toHaveLength(undeliveredLimit);
    expect(browser.stored()).toEqual([]);
  });

  test('are sent one by one, each under its own key', async () => {
    await keep('one', sent);
    await keep('two', sent);
    browser.returnToSite();
    await giveUndeliveredOf('two');
    expect(browser.answers).toEqual([{ ...sent, id: 'two' }]);
    expect(browser.stored()).toHaveLength(1);
  });

  test('lose the oldest refusal above the limit', async () => {
    await fill(refusal, undeliveredLimit + 1, 'refusal');
    const ids = await given();
    expect(ids).toHaveLength(undeliveredLimit);
    expect(ids).not.toContain('refusal0');
  });

  test.each([
    ['a result', sent],
    ['an answer that names the transaction', notKnown],
    ['an answer that the outcome is not known', outcomeUnknown],
  ])('lose %s only after every refusal', async (_, response) => {
    await keep('txid', response);
    await fill(notSent, 1, 'refusal');
    await fill(sent, undeliveredLimit - 1, 'sent');
    const ids = await given();
    expect(ids).toHaveLength(undeliveredLimit);
    expect(ids).toContain('txid');
    expect(ids).not.toContain('refusal0');
  });

  test('take no new refusal when every other one is a result', async () => {
    await fill(sent, undeliveredLimit, 'sent');
    await keep('refusal', refusal);
    const ids = await given();
    expect(ids).toHaveLength(undeliveredLimit);
    expect(ids).not.toContain('refusal');
  });

  test('are as many as the limit when several come at once', async () => {
    await fill(refusal, undeliveredLimit, 'refusal');
    await Promise.all(['a', 'b', 'c', 'd'].map(name => keep(name, sent)));
    const ids = await given();
    expect(ids).toHaveLength(undeliveredLimit);
    expect(ids).toEqual(expect.arrayContaining(['a', 'b', 'c', 'd']));
  });
});

test('an answer above the limit is sent to its page, which is there', async () => {
  browser.leaveSite();
  await fill(sent, undeliveredLimit, 'sent');
  browser.returnToSite();
  await keep('refusal', refusal);
  expect(browser.answers).toEqual([{ ...refusal, id: 'refusal' }]);
  expect(keptIds()).not.toContain('refusal');
  expect(browser.stored()).toHaveLength(undeliveredLimit);
});

describe('an answer kept for a page that was left', () => {
  const signature = { result: { hex: '70736274ff' } };

  test('goes to no other page in the tab, and to no new document of the site', async () => {
    await keep('one', sent);
    browser.navigateSite('ANOTHER');
    await connect('ANOTHER', 'https://other.example');
    await connect('ANOTHER', origin);
    expect(browser.answers).toEqual([]);
    expect(keptIds()).toEqual(['one']);
  });

  test('stays when the wallet is locked if a transaction may have been sent, and goes if not', async () => {
    await keep('sent', sent);
    await keep('refusal', refusal);
    await keep('notSent', notSent);
    await keep('notKnown', notKnown);
    await keep('outcomeUnknown', outcomeUnknown);
    await keep('signature', signature);
    await dropUndeliveredOnLock();
    const kept = ['sent', 'notKnown', 'outcomeUnknown'];
    expect(keptIds()).toEqual(kept);
    expect(await given()).toEqual(kept);
  });

  test('goes when the wallet is removed, and the rest of the session stays', async () => {
    await keep('sent', sent);
    await keep('refusal', refusal);
    await browser.chrome.storage.session.set({ other: 'stays' });
    await dropUndelivered();
    expect(browser.stored()).toEqual(['stays']);
  });

  test('is not sent any more after it was dropped', async () => {
    browser.leaveSite();
    await keep('refusal', refusal);
    const open = giveUndeliveredOf('refusal');
    await settle();
    await dropUndeliveredOnLock();
    browser.goOnInTab();
    browser.returnToSite();
    await open;
    await connect(frame.documentId, origin);
    expect(browser.answers).toEqual([]);
  });

  test('waits as long as the browser keeps a page, and no longer', async () => {
    browser.leaveSite();
    await keep('older', sent);
    vi.advanceTimersByTime(undeliveredMs - 2);
    await connect('ANOTHER', origin);
    expect(keptIds()).toEqual(['older']);
    await keep('newer', sent);
    await connect('ANOTHER', origin);
    expect(keptIds()).toEqual(['newer']);
  });

  test('goes at the next start of the background when its time is over', async () => {
    browser.leaveSite();
    await keep('one', sent);
    vi.advanceTimersByTime(undeliveredMs);
    await giveUndelivered();
    expect(browser.stored()).toEqual([]);
  });

  test('is sent as it goes, for a page that is there again', async () => {
    await keep('one', sent);
    vi.advanceTimersByTime(undeliveredMs);
    await giveUndelivered();
    expect(browser.answers).toEqual([{ ...sent, id: 'one' }]);
    expect(browser.stored()).toEqual([]);
  });

  test('goes by itself when its time is over', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    browser.leaveSite();
    await keep('one', sent);
    await vi.advanceTimersByTimeAsync(undeliveredMs - 2);
    expect(keptIds()).toEqual(['one']);
    await vi.advanceTimersByTimeAsync(1);
    expect(browser.stored()).toEqual([]);
  });
});
