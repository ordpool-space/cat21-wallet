import { type Page, expect } from '@playwright/test';

import { closeOnceAnswered } from './close-once-answered';

/**
 * Waits until the page can ask the wallet: the content script listens before it
 * adds the provider, and it adds the provider once the page has a body.
 */
async function waitForProvider(site: Page) {
  await site.waitForFunction(`'Cat21Provider' in window`);
}

/** Opens the test site, ready for a request to the wallet. */
export async function openTestSite(page: Page) {
  await page.goto('localhost:3000');
  await waitForProvider(page);
}

/** Loads the test site again, ready for a request to the wallet. */
export async function reloadTestSite(page: Page) {
  await page.reload();
  await waitForProvider(page);
}

/**
 * Asks for the addresses: the only window there is now, so no other one is on
 * its way. `opened` has the windows since the site was open, and
 * `followRequests` ran before.
 */
export async function expectOnlyWindow(site: Page, opened: Page[]) {
  await site.evaluate(`void window.Cat21Provider.request('getAddresses').catch(() => undefined)`);
  await expect
    .poll(() => opened.map(window => new URL(window.url()).hash.split('?')[0]))
    .toEqual(['#/get-addresses']);
  await closeOnceAnswered(opened[0]);
}
