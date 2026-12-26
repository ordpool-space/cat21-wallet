import { requestWindow } from '@tests/unit/request-window';

import {
  forgetRequest,
  keepRequest,
  readRequestEnd,
  requestKeyParam,
  takeAnswer,
} from '@shared/messaging/answer-on-window-close';

import { keepWindowOfPage } from './request-key';

const mocks = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('./initial-search-params', () => ({
  get initialSearchParams() {
    return mocks.params;
  },
}));

const key = 'one';
const otherWindowId = 12;
let browser: ReturnType<typeof requestWindow>;
beforeEach(async () => {
  browser = requestWindow();
  vi.stubGlobal('chrome', browser.chrome);
  await keepRequest(key, {
    frame: { documentId: 'DOC', tabId: 7 },
    response: 'rejected',
    ifUnreadable: 'unknown',
  });
});
afterEach(() => vi.unstubAllGlobals());
function settle() {
  return new Promise(resolve => setTimeout(resolve));
}

describe(keepWindowOfPage.name, () => {
  it('ties the request of the page to its window', async () => {
    mocks.params = new URLSearchParams({ [requestKeyParam]: key });
    keepWindowOfPage();
    await settle();
    browser.showIn(otherWindowId);
    expect(await readRequestEnd(key)).toBe('elsewhere');
  });

  it('delivers an answer an earlier page of the request left undelivered', async () => {
    mocks.params = new URLSearchParams({ [requestKeyParam]: key });
    await takeAnswer(key, 'answer');
    keepWindowOfPage();
    await settle();
    expect(browser.answers).toEqual(['answer']);
    browser.close();
    expect(await readRequestEnd(key)).toBe('answered');
  });

  it('keeps nothing for a page without a request', async () => {
    mocks.params = new URLSearchParams();
    keepWindowOfPage();
    await settle();
    browser.showIn(otherWindowId);
    expect(await readRequestEnd(key)).toBeNull();
    await forgetRequest(key);
    expect(browser.stored()).toEqual([]);
  });
});
