import { requestWindow } from '@tests/unit/request-window';

import {
  answerDelivered,
  deliverKeptAnswer,
  forgetRequest,
  keepAnswerOnClose,
  keepOwnWindowOfRequest,
  keepRequest,
  keepWindowOfRequest,
  readAnswerOnClose,
  readRequestEnd,
  takeAnswer,
  takeApproval,
  withdrawRefusalOnClose,
} from './answer-on-window-close';

const stages = ['refused', 'approved', 'signed', 'sending', 'answered'] as const;
const openStages = ['refused', 'approved', 'signed', 'sending'] as const;
const pairs = openStages.flatMap(kept => stages.map(next => [kept, next] as const));
const windowId = 11;
const otherWindowId = 12;
const frame = { documentId: 'DOC', tabId: 7 };
const key = 'one';
const rejection = { frame, response: 'rejected', ifUnreadable: 'unknown' };

function answerOf(stage: string) {
  return { kind: 'answer' as const, response: stage };
}
async function keptResponse() {
  return (await readAnswerOnClose(key))?.answer;
}

let browser: ReturnType<typeof requestWindow>;
beforeEach(async () => {
  browser = requestWindow(windowId);
  vi.stubGlobal('chrome', browser.chrome);
  await keepRequest(key, rejection);
});
afterEach(() => vi.unstubAllGlobals());

describe('the answer kept for a closed window', () => {
  it.each(pairs)('of the stage "%s", then one of "%s": the later stage stays', async (a, b) => {
    // Both at once, as a page writes them within one render.
    await Promise.all([
      keepAnswerOnClose(key, a, answerOf(a)),
      keepAnswerOnClose(key, b, answerOf(b)),
    ]);
    const later = stages.indexOf(a) > stages.indexOf(b) ? a : b;
    expect(await keptResponse()).toEqual(answerOf(later));
  });

  it.each(stages)('of the stage "%s" stays once the request is answered', async stage => {
    await keepAnswerOnClose(key, 'answered', { kind: 'answered' });
    expect(await keepAnswerOnClose(key, stage, answerOf(stage))).toBe(false);
    expect(await keptResponse()).toEqual({ kind: 'answered' });
  });

  it.each(stages)(
    'of the stage "%s" goes with a withdrawn refusal only if it is one',
    async stage => {
      await keepAnswerOnClose(key, stage, answerOf(stage));
      await withdrawRefusalOnClose(key);
      expect(await keptResponse()).toEqual(answerOf(stage === 'refused' ? 'rejected' : stage));
    }
  );

  describe('beside a note nobody can read', () => {
    beforeEach(() => browser.chrome.storage.session.set({ [`request-note-${key}`]: 'unreadable' }));

    it('is no refusal, so the request takes no approval after it', async () => {
      expect(await keepAnswerOnClose(key, 'refused', answerOf('refused'))).toBe(true);
      expect(await takeApproval(key, answerOf('approved'))).toBe('approved');
      expect(await keptResponse()).toMatchObject(answerOf('unknown'));
      await withdrawRefusalOnClose(key);
      expect(await readRequestEnd(key)).toBe('approved');
    });

    it.each(['approved', 'signed', 'sending', 'answered'] as const)(
      'is the one of the stage "%s"',
      async stage => {
        expect(await keepAnswerOnClose(key, stage, answerOf(stage))).toBe(true);
        expect(await keptResponse()).toMatchObject(answerOf(stage));
      }
    );
  });

  it('is kept after a write that failed', async () => {
    browser.failWrites(1);
    await expect(keepAnswerOnClose(key, 'approved', answerOf('approved'))).rejects.toThrow();
    await keepAnswerOnClose(key, 'signed', answerOf('signed'));
    expect(await keptResponse()).toEqual(answerOf('signed'));
  });

  it('is kept from the window of the request only', async () => {
    await keepWindowOfRequest(key, windowId);
    browser.showIn(otherWindowId);
    expect(await keepAnswerOnClose(key, 'refused', answerOf('refused'))).toBe(false);
    expect(await keptResponse()).toEqual(answerOf('rejected'));
    browser.showIn(windowId);
    expect(await keepAnswerOnClose(key, 'refused', answerOf('refused'))).toBe(true);
    expect(await keptResponse()).toEqual(answerOf('refused'));
  });

  it('is withdrawn from the window of the request only', async () => {
    await keepWindowOfRequest(key, windowId);
    await keepAnswerOnClose(key, 'refused', answerOf('refused'));
    browser.showIn(otherWindowId);
    await withdrawRefusalOnClose(key);
    expect(await keptResponse()).toEqual(answerOf('refused'));
    browser.showIn(windowId);
    await withdrawRefusalOnClose(key);
    expect(await keptResponse()).toEqual(answerOf('rejected'));
  });

  it('is gone once forgotten', async () => {
    await keepAnswerOnClose(key, 'approved', answerOf('approved'));
    await forgetRequest(key);
    expect(browser.stored()).toEqual([]);
    expect(await readAnswerOnClose(key)).toBeNull();
  });
});

describe('the window a page keeps for its request', () => {
  it('is its own while the background has named none', async () => {
    await keepOwnWindowOfRequest(key);
    browser.showIn(otherWindowId);
    expect(await readRequestEnd(key)).toBe('elsewhere');
    browser.showIn(windowId);
    expect(await readRequestEnd(key)).toBeNull();
  });

  it('never takes the place of the one that is kept', async () => {
    await keepWindowOfRequest(key, windowId);
    browser.showIn(otherWindowId);
    await keepOwnWindowOfRequest(key);
    expect(await readRequestEnd(key)).toBe('elsewhere');
  });

  it('brings no removed request back', async () => {
    await forgetRequest(key);
    await keepOwnWindowOfRequest(key);
    expect(browser.stored()).toEqual([]);
  });
});

describe('the approval of a request', () => {
  const approval = answerOf('approved');

  it('is given once, also when two pages ask at the same time', async () => {
    const ends = await Promise.all([takeApproval(key, approval), takeApproval(key, approval)]);
    expect(ends).toEqual([null, 'approved']);
  });

  it('is given in the window of the request only', async () => {
    await keepWindowOfRequest(key, windowId);
    browser.showIn(otherWindowId);
    expect(await readRequestEnd(key)).toBe('elsewhere');
    expect(await takeApproval(key, approval)).toBe('elsewhere');
    browser.showIn(windowId);
    expect(await takeApproval(key, approval)).toBeNull();
  });

  it('is given in one window when the background does not know it yet', async () => {
    expect(await takeApproval(key, approval)).toBeNull();
    browser.showIn(otherWindowId);
    expect(await takeApproval(key, approval)).toBe('elsewhere');
  });

  it('is given to no request that is not kept', async () => {
    expect(await readRequestEnd('two')).toBe('gone');
    expect(await takeApproval('two', approval)).toBe('gone');
    expect(await takeApproval('', approval)).toBe('gone');
  });

  it('is given to no request that was removed', async () => {
    await forgetRequest(key);
    expect(await readRequestEnd(key)).toBe('gone');
    expect(await takeApproval(key, approval)).toBe('gone');
    expect(await keepAnswerOnClose(key, 'sending', answerOf('sending'))).toBe(false);
    expect(browser.stored()).toEqual([]);
  });

  it('of one request leaves another one of the same document open', async () => {
    await keepRequest('two', rejection);
    expect(await takeApproval(key, approval)).toBeNull();
    expect(await readRequestEnd('two')).toBeNull();
    expect(await takeApproval('two', approval)).toBeNull();
  });
});

describe('the answer of a request', () => {
  it('is given once, and nothing is approved after it', async () => {
    expect(await Promise.all([takeAnswer(key, 'answer'), takeAnswer(key, 'answer')])).toEqual([
      true,
      false,
    ]);
    expect(await takeApproval(key, answerOf('approved'))).toBe('answered');
  });

  it('is given in the window of the request only', async () => {
    await keepWindowOfRequest(key, windowId);
    browser.showIn(otherWindowId);
    expect(await takeAnswer(key, 'answer')).toBe(false);
    browser.showIn(windowId);
    expect(await takeAnswer(key, 'answer')).toBe(true);
  });

  it('removes the request when it cannot be recorded', async () => {
    browser.failWrites(1);
    expect(await takeAnswer(key, 'answer')).toBe(true);
    expect(browser.stored()).toEqual([]);
    expect(await takeApproval(key, answerOf('approved'))).toBe('gone');
  });

  it('is kept for the site until it is delivered', async () => {
    await takeAnswer(key, 'answer');
    expect(await keptResponse()).toEqual(answerOf('answer'));
    expect(await readRequestEnd(key)).toBe('answered');
    await answerDelivered(key);
    expect(await keptResponse()).toEqual({ kind: 'answered' });
    expect(await readRequestEnd(key)).toBe('answered');
  });

  it('leaves what an approved request kept when it cannot be recorded', async () => {
    await takeApproval(key, answerOf('approved'));
    browser.failWrites(1);
    expect(await takeAnswer(key, 'answer')).toBe(true);
    expect(await keptResponse()).toEqual(answerOf('approved'));
    expect(await takeApproval(key, answerOf('again'))).toBe('approved');
    await answerDelivered(key);
    expect(browser.stored()).toEqual([]);
  });

  it('is delivered again by a page that finds it undelivered, and then no more', async () => {
    await takeAnswer(key, 'answer');
    await deliverKeptAnswer(key);
    expect(browser.answers).toEqual(['answer']);
    await deliverKeptAnswer(key);
    expect(browser.answers).toEqual(['answer']);
  });

  it('stays undelivered when the message to the site fails', async () => {
    await takeAnswer(key, 'answer');
    browser.navigateSite('ANOTHER');
    await expect(deliverKeptAnswer(key)).rejects.toThrow('Receiving end');
    expect(await keptResponse()).toEqual(answerOf('answer'));
    expect(browser.answers).toEqual([]);
  });

  it('is delivered by no page while the request is open', async () => {
    await keepAnswerOnClose(key, 'refused', answerOf('refused'));
    await deliverKeptAnswer(key);
    expect(browser.answers).toEqual([]);
  });

  it('is not given when the request can be neither recorded nor removed', async () => {
    browser.failWrites(1);
    const { storage } = browser.chrome;
    const session = { ...storage.session, remove: () => Promise.reject(new Error('No storage')) };
    vi.stubGlobal('chrome', { ...browser.chrome, storage: { ...storage, session } });
    await expect(takeAnswer(key, 'answer')).rejects.toThrow('No storage');
    expect(await keptResponse()).toEqual(answerOf('rejected'));
  });
});
