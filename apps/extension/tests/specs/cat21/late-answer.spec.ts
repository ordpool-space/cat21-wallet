import { type BrowserContext, type Page, expect } from '@playwright/test';
import { publicTestFingerprint } from '@tests/page-object-models/onboarding.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import {
  closeOnceAnswered,
  followRequests,
  waitForOpenRequests,
} from '../../fixtures/close-once-answered';
import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/*
 * A window that hears late what is stored says so, stores nothing meanwhile, and opens by itself
 * once it hears it. The storage is the browser's own: only the answers to the reads of a page are
 * held back until the test releases them, so the limit runs out on any machine. Each one says
 * what was stored when it was asked.
 */
const text =
  'The wallet could not read what is stored in this browser, so it stopped and deleted nothing. Reload to try again. If this message stays, close the browser completely and open it again. Do not remove the extension: that would delete a wallet stored here.';
const flag = 'spec-answer-held';
const release = 'spec-release-answer';
// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4823/';

interface Reads {
  /** How many reads of the stored state have no answer yet, and when that changed last. */
  open: number;
  changedAt: number;
}

/** While the flag is set, a page hears what is stored only from `release` on. */
async function holdAnswers(context: BrowserContext) {
  await context.addInitScript(
    names => {
      if (location.protocol !== 'chrome-extension:') return;
      if (localStorage.getItem(names.flag) === null) return;
      const released = new Promise(resolve => {
        window.addEventListener(names.release, resolve, { once: true });
      });
      const reads: Reads = { open: 0, changedAt: Date.now() };
      Object.assign(window, { specReads: () => reads });
      function change(by: number) {
        reads.open += by;
        reads.changedAt = Date.now();
      }
      const { local } = chrome.storage;
      const get = local.get.bind(local);
      Object.defineProperty(local, 'get', {
        async value(keys: string | string[] | null, ...rest: []) {
          if (![keys].flat().includes('persist:root')) return get(keys, ...rest);
          change(1);
          try {
            const answer = await get(keys, ...rest);
            await released;
            return answer;
          } finally {
            change(-1);
          }
        },
      });
    },
    { flag, release }
  );
}

/** How many reads are open once nothing changed about them for a while. */
async function expectReads(page: Page, isHeld: boolean) {
  await expect
    .poll(async () => {
      const { open, changedAt }: Reads = await page.evaluate('specReads()');
      return { isHeld: open > 0, isQuiet: Date.now() - changedAt >= 500 };
    })
    .toEqual({ isHeld, isQuiet: true });
}

async function readStored(context: BrowserContext) {
  const [worker] = context.serviceWorkers();
  return worker.evaluate(async () =>
    JSON.stringify(await chrome.storage.local.get('persist:root'))
  );
}

async function expectLate(page: Page) {
  await expectReads(page, true);
  await expect(page.getByRole('alert')).toHaveText(text, { timeout: 15_000 });
  await expect(page.getByRole('button')).toHaveText(['Reload']);
}

/** Closes nothing and loads nothing: the page that said it is late goes on. */
async function letAnswer(page: Page) {
  await page.evaluate(name => window.dispatchEvent(new Event(name)), release);
}

test.beforeEach(async ({ context, extensionId, globalPage, onboardingPage, page }) => {
  test.setTimeout(180_000);
  followRequests(context);
  await holdAnswers(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithPublicTestWallet(extensionId);
  await expect.poll(() => readStored(context)).toContain(publicTestFingerprint);
  await page.evaluate(name => localStorage.setItem(name, 'yes'), flag);
  await waitForOpenRequests(page, []);
  await page.goto('about:blank');
});

for (const address of ['index.html', 'popup.html', 'action-popup.html']) {
  test(`${address} opens by itself once a late answer is there`, async ({
    context,
    extensionId,
    page,
  }) => {
    const before = await readStored(context);
    await page.goto(`chrome-extension://${extensionId}/${address}`);
    await expectLate(page);
    expect(await readStored(context)).toBe(before);

    await letAnswer(page);
    await expect(page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: text })).toHaveCount(0);
    expect(await readStored(context)).toContain(publicTestFingerprint);
    await waitForOpenRequests(page, []);
  });
}

test('asks for the password when the wallet was locked meanwhile', async ({
  context,
  extensionId,
  page,
}) => {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await expectLate(page);
  const [worker] = context.serviceWorkers();
  await worker.evaluate(() =>
    chrome.storage.session.remove(['encryptionKey', 'walletUnlocked', 'walletUnlockId'])
  );
  await letAnswer(page);
  await expect(page.getByTestId(SettingsSelectors.EnterPasswordInput)).toBeVisible();
  await waitForOpenRequests(page, []);
});

test('stays when the late answer is no longer what is stored, and "Reload" leads on', async ({
  context,
  extensionId,
  page,
}) => {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await expectLate(page);
  const [worker] = context.serviceWorkers();
  await worker.evaluate(() => chrome.storage.local.remove('persist:root'));
  await letAnswer(page);
  await expectReads(page, false);
  await expect(page.getByRole('alert')).toHaveText(text);
  expect(await readStored(context)).toBe('{}');

  await page.evaluate(name => localStorage.removeItem(name), flag);
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(page.getByText('Create new wallet')).toBeVisible();
  await waitForOpenRequests(page, []);
});

test('the window of a request opens late, and the request is still answered', async ({
  context,
}) => {
  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  await connectSite(context, siteUrl);
  const site = await context.newPage();
  await site.goto(siteUrl);
  await site.waitForFunction(`'Cat21Provider' in window`);
  const ask = `window.Cat21Provider.request('signMessage', { message: 'Hello' }).catch(error => error)`;

  const opens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(ask);
  const request = await opens;
  await expectLate(request);
  await letAnswer(request);
  await expect(request.getByText('Hello')).toBeVisible();
  await waitForOpenRequests(request, []);
  const closes = request.waitForEvent('close');
  await request.getByRole('button', { name: 'Cancel', exact: true }).click();
  await closes;
  expect(await answer).toHaveProperty('error');

  // A window that never opens refuses the request when it is closed.
  const opensAgain = context.waitForEvent('page');
  const refused: Promise<unknown> = site.evaluate(ask);
  const late = await opensAgain;
  await expectLate(late);
  await closeOnceAnswered(late);
  expect(await refused).toHaveProperty('error');
});
