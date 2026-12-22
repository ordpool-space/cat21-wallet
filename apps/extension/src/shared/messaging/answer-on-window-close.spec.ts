import { requestWindow } from '@tests/unit/request-window';

import {
  forgetAnswerOnClose,
  keepAnswerOnClose,
  keepRejectionOnClose,
  readAnswerOnClose,
  withdrawRefusalOnClose,
} from './answer-on-window-close';

const stages = ['refused', 'approved', 'signed', 'sending', 'answered'] as const;
const pairs = stages.flatMap(kept => stages.map(next => [kept, next] as const));
const windowId = 11;
const frame = { documentId: 'DOC', tabId: 7 };

function answerOf(stage: string) {
  return { kind: 'answer' as const, response: stage };
}
async function keptResponse() {
  return (await readAnswerOnClose(windowId))?.answer;
}

describe('the answer kept for a closed window', () => {
  let browser: ReturnType<typeof requestWindow>;
  beforeEach(async () => {
    browser = requestWindow(windowId);
    vi.stubGlobal('chrome', browser.chrome);
    await keepRejectionOnClose(windowId, { frame, response: 'rejected', ifUnreadable: 'unknown' });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(pairs)('of the stage "%s", then one of "%s": the later stage stays', async (a, b) => {
    // Both at once, as a page writes them within one render.
    await Promise.all([
      keepAnswerOnClose(a, frame, answerOf(a)),
      keepAnswerOnClose(b, frame, answerOf(b)),
    ]);
    const later = stages.indexOf(a) > stages.indexOf(b) ? a : b;
    expect(await keptResponse()).toEqual(answerOf(later));
  });

  it.each(stages)(
    'of the stage "%s" goes with a withdrawn refusal only if it is one',
    async stage => {
      await keepAnswerOnClose(stage, frame, answerOf(stage));
      await withdrawRefusalOnClose();
      expect(await keptResponse()).toEqual(answerOf(stage === 'refused' ? 'rejected' : stage));
    }
  );

  it('is kept after a write that failed', async () => {
    browser.failWrites(1);
    await expect(keepAnswerOnClose('approved', frame, answerOf('approved'))).rejects.toThrow();
    await keepAnswerOnClose('signed', frame, answerOf('signed'));
    expect(await keptResponse()).toEqual(answerOf('signed'));
  });

  it('is gone once forgotten', async () => {
    await keepAnswerOnClose('approved', frame, answerOf('approved'));
    await forgetAnswerOnClose(windowId);
    expect(browser.stored()).toEqual([]);
    expect(await readAnswerOnClose(windowId)).toBeNull();
  });
});
