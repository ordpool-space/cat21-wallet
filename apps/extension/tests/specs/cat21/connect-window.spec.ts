import { expect } from '@playwright/test';

import { closeOnceAnswered, followRequests } from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';

/**
 * The window of a getAddresses request names the account by its bitcoin address
 * alone, whole and beside the balance, while the balance is read and after it.
 */

// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4821/';

test('the connect window shows one whole bitcoin address', async ({
  context,
  extensionId,
  globalPage,
  onboardingPage,
}) => {
  test.slow();
  followRequests(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithTestAccount(extensionId);
  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  const site = await context.newPage();
  await site.goto(siteUrl);
  await site.waitForFunction(`'Cat21Provider' in window`);
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.Cat21Provider.request('getAddresses').catch(error => error)`
  );
  const popup = await popupOpens;
  await popup.setViewportSize({ width: 390, height: 600 });
  const address = popup.getByText(/^bc1q\w*…\w{4}$|^bc1q?\w*\.{3}\w{4}$/u);
  await expect(address).toBeVisible();
  await expect(popup.getByText(/\bS[PT]\w+(?:…|\.{3})/u)).toHaveCount(0);

  // Whole: no box around the address is narrower than its content.
  function cutBy() {
    return address.evaluate(element => {
      const right = element.getBoundingClientRect().right;
      const boxes: string[] = [];
      for (let box = element.parentElement; box; box = box.parentElement)
        if (box.getBoundingClientRect().right < right) boxes.push(box.className);
      return boxes;
    });
  }
  expect(await cutBy()).toEqual([]);
  await expect(popup.getByText('Scanning addresses')).toHaveCount(0, { timeout: 60_000 });
  expect(await cutBy()).toEqual([]);

  await closeOnceAnswered(popup);
  expect(await answer).toHaveProperty('error');
});
