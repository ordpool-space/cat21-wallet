import type { BrowserContext, Page } from '@playwright/test';

import {
  closeOnceAnswered,
  followRequests,
  waitForOpenRequests,
} from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';

// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4821/';

test.describe('the requests of a page that is about to close', () => {
  async function openPage(context: BrowserContext) {
    followRequests(context);
    await context.route(siteUrl, route =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Page</title>' })
    );
    const page = await context.newPage();
    await page.goto(siteUrl);
    return page;
  }
  /** Asks for a path and looks at the status only. */
  function ask(page: Page) {
    return page.evaluate(`void fetch('${siteUrl}answer').then(({ status }) => status)`);
  }

  test('are over with their answer, also when the page leaves its body unread', async ({
    context,
  }) => {
    const page = await openPage(context);
    await context.route(`${siteUrl}answer`, route =>
      route.fulfill({ status: 404, headers: { 'cache-control': 'no-store' }, body: 'not found' })
    );
    await ask(page);
    await closeOnceAnswered(page);
  });

  test('are open until they have an answer', async ({ context }) => {
    const page = await openPage(context);
    const asked = Promise.withResolvers<() => Promise<void>>();
    await context.route(`${siteUrl}answer`, route => asked.resolve(() => route.fulfill()));
    await ask(page);
    const answer = await asked.promise;
    await waitForOpenRequests(page, ['GET']);
    await answer();
    await closeOnceAnswered(page);
  });

  test('count what the service worker posts until it has an answer', async ({ context }) => {
    const page = await openPage(context);
    const asked = Promise.withResolvers<() => Promise<void>>();
    await context.route(`${siteUrl}answer`, route => asked.resolve(() => route.fulfill()));
    const [worker] = context.serviceWorkers();
    await worker.evaluate(`void fetch('${siteUrl}answer', { method: 'POST' })`);
    const answer = await asked.promise;
    await waitForOpenRequests(page, ['POST']);
    await answer();
    await closeOnceAnswered(page);
  });
});
