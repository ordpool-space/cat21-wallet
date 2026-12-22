import { requestWindow } from '@tests/unit/request-window';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  giveUndeliveredOf,
  giveUndeliveredTo,
  keepUndelivered,
  undeliveredLimit,
} from './undelivered-answers';

const frame = { documentId: 'DOC', tabId: 7 };
const origin = 'https://site.example';
const refusal = { error: { code: 4001, message: 'no' } };
const notSent = { error: { code: 4002, message: 'no', data: { responseBody: 'min relay fee' } } };
const sent = { result: { txid: 'ab' } };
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

async function keep(name: string, response: object) {
  await keepUndelivered(name, { ...frame, origin, response: { ...response, id: name } });
  vi.advanceTimersByTime(1);
}
async function fill(response: object, count: number, name: string) {
  for (let index = 0; index < count; index++) await keep(`${name}${index}`, response);
}
/** The ids of what the page gets. */
async function given() {
  await giveUndeliveredTo(frame, origin);
  return browser.answers.map(answer => Reflect.get(Object(answer), 'id'));
}

describe('the answers kept for pages that were left', () => {
  test('are as many as the limit, and all are given', async () => {
    await fill(refusal, undeliveredLimit, 'refusal');
    expect(await given()).toHaveLength(undeliveredLimit);
    expect(browser.stored()).toEqual([]);
  });

  test('are sent one by one, each under its own key', async () => {
    await keep('one', sent);
    await keep('two', sent);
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
});
