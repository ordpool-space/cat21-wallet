import { type BrowserContext, type Page, expect } from '@playwright/test';
import { publicTestFingerprint } from '@tests/page-object-models/onboarding.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';

import {
  closeOnceAnswered,
  followRequests,
  waitForOpenRequests,
} from '../../fixtures/close-once-answered';
import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';
import { takeUxPicture } from '../../fixtures/ux-picture';

/*
 * A window that cannot read the stored state says so in place of every page and stores
 * nothing, in the popup, in a tab and in the window of a request. The storage of the
 * browser is the real one; the read of the state fails in the pages alone.
 */
const text =
  'The wallet could not read what is stored in this browser, so it stopped and deleted nothing. Reload to try again. If this message stays, close the browser completely and open it again. Do not remove the extension: that would delete a wallet stored here.';
const flag = 'spec-state-unreadable';
// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4822/';

/** While the flag is set, a page of the extension fails to read the stored state. */
async function letReadsFail(context: BrowserContext) {
  await context.addInitScript(name => {
    if (location.protocol !== 'chrome-extension:' || localStorage.getItem(name) === null) return;
    const { local } = chrome.storage;
    const get = local.get.bind(local);
    Object.defineProperty(local, 'get', {
      value: (keys: string | string[] | null, ...rest: []) =>
        [keys].flat().includes('persist:root')
          ? Promise.reject(new Error('IO error'))
          : get(keys, ...rest),
    });
  }, flag);
}

async function readStored(context: BrowserContext) {
  const [worker] = context.serviceWorkers();
  return worker.evaluate(async () =>
    JSON.stringify(await chrome.storage.local.get('persist:root'))
  );
}

async function expectStopped(page: Page) {
  await expect(page.getByRole('alert')).toHaveText(text);
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
  await expect(page.locator('#splash-screen')).toHaveCount(0);
}

test('a window without the stored state says so, stores nothing and opens again', async ({
  context,
  extensionId,
  globalPage,
  onboardingPage,
  page,
}) => {
  test.setTimeout(180_000);
  followRequests(context);
  await letReadsFail(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithPublicTestWallet(extensionId);
  await expect.poll(() => readStored(context)).toContain(publicTestFingerprint);
  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  await connectSite(context, siteUrl);
  const site = await context.newPage();
  await site.goto(siteUrl);
  await site.waitForFunction(`'Cat21Provider' in window`);

  await page.evaluate(name => localStorage.setItem(name, 'yes'), flag);
  await waitForOpenRequests(page, []);
  await page.goto('about:blank');
  const before = await readStored(context);

  for (const [name, address] of [
    ['tab', 'index.html'],
    ['popup', 'popup.html'],
    ['forgot-password', 'index.html#/forgot-password'],
  ]) {
    await page.goto('about:blank');
    await page.goto(`chrome-extension://${extensionId}/${address}`);
    await expectStopped(page);
    await takeUxPicture(page, `stored-state-unreadable-${name}`);
  }

  const opens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.Cat21Provider.request('signMessage', { message: 'Hello' }).catch(error => error)`
  );
  const request = await opens;
  await expectStopped(request);
  await closeOnceAnswered(request);
  const refused = await answer;
  expect(refused).toHaveProperty('error');
  expect(refused).not.toHaveProperty('result');
  expect(await readStored(context)).toBe(before);

  await page.evaluate(name => localStorage.removeItem(name), flag);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await expect(page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();
});
