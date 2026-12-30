import { type Page, expect } from '@playwright/test';

import { closeOnceAnswered, followRequests } from '../../fixtures/close-once-answered';
import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/**
 * The window of a signMessage request shows the whole message, whatever its
 * longest word, with its spaces and empty lines, and both buttons within its margins. 390 px is the width the
 * wallet opens the window with; a frame of the system leaves less.
 */

// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4821/';
const longWord = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const message = `I control ${longWord}\n${longWord.repeat(3)}\n\nuntil  2026-12-24`;

function measure(popup: Page) {
  return popup.evaluate(() => {
    function isCut(element: Element) {
      return element.scrollWidth > element.clientWidth;
    }
    return {
      page: isCut(document.documentElement),
      cut: [...document.querySelectorAll('body *')]
        .filter(element => element.textContent?.includes('I control') && isCut(element))
        .map(element => element.className),
    };
  });
}

test('the window of a signMessage request shows the whole message', async ({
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
  await connectSite(context, siteUrl);
  const site = await context.newPage();
  await site.goto(siteUrl);
  await site.waitForFunction(`'Cat21Provider' in window`);
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.Cat21Provider.request('signMessage', ${JSON.stringify({ message })}).catch(error => error)`
  );
  const popup = await popupOpens;
  const sign = popup.getByRole('button', { name: 'Sign', exact: true });
  const cancel = popup.getByRole('button', { name: 'Cancel', exact: true });
  await expect(sign).toBeVisible();
  await expect(popup.getByText(/^Requested by/u)).not.toContainText('using');

  for (const width of [390, 360]) {
    await popup.setViewportSize({ width, height: 844 });
    expect({ width, ...(await measure(popup)) }).toEqual({ width, page: false, cut: [] });
    // The lines of the message: the first two, an empty one and the last.
    const lines = popup.getByText('I control').locator('..').locator('> *');
    expect(await lines.last().innerText()).toBe('until  2026-12-24');
    expect((await lines.nth(2).boundingBox())?.height).toBe(
      (await lines.last().boundingBox())?.height
    );
    const box = await popup.getByText('I control').locator('..').locator('..').boundingBox();
    const [left, right] = [await cancel.boundingBox(), await sign.boundingBox()];
    expect(left?.x).toBe(box?.x);
    expect(left?.width).toBe(right?.width);
    expect((right?.x ?? 0) + (right?.width ?? 0)).toBe((box?.x ?? 0) + (box?.width ?? 0));
  }

  await closeOnceAnswered(popup);
  expect(await answer).toHaveProperty('error');
});
