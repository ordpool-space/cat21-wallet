import { type Page, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';

/**
 * The notice the CAT-21 wallet shows across a page that talks to real Leather
 * (`src/content-scripts/leather-notice.ts`). Leather's inpage script fires its
 * `request` DOM event; this page fires the same event, as Leather's would.
 *
 * "No notice" is checked after a request through `window.Cat21Provider` has
 * gone to the background and back: the content script read the stored choice
 * (chrome.storage.local) long before that round trip ends.
 */
const NOTICE_TEXT =
  "CAT-21 wallet: This site is connecting to Leather. CAT-21 wallet speaks Leather's Bitcoin interface, so it works with Bitcoin sites built for Leather. Both wallets are active right now, so CAT-21 wallet gives way to Leather. To use CAT-21 wallet here instead, turn off Leather in your browser's extension settings.";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

async function openTestPage(page: Page, extensionId: string, signIn: () => Promise<void>) {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await signIn();
  await page.goto('localhost:3000', { waitUntil: 'networkidle' });
}

/** Fires the DOM event Leather's inpage script fires for a request. */
async function leatherRequest(page: Page) {
  await page.evaluate(`document.dispatchEvent(
    new CustomEvent('request', {
      detail: { jsonrpc: '2.0', id: 'leather-request', method: 'getAddresses', params: {} },
    })
  )`);
}

/** A round trip through this wallet's own provider. */
async function ownRoundTrip(page: Page) {
  await page.evaluate(`window.Cat21Provider.request('getInfo')`);
}

function notice(page: Page) {
  return page.locator('[data-cat21-leather-notice] .bar');
}

test.describe('Leather notice', () => {
  test('a Leather request shows the notice, and the page stays usable', async ({
    page,
    extensionId,
    onboardingPage,
  }) => {
    await openTestPage(page, extensionId, () => onboardingPage.signInWithTestAccount(extensionId));
    // A control of the page's own, below the top edge the notice sits on.
    await page.evaluate(`(() => {
      const b = document.createElement('button');
      b.id = 'page-control';
      b.textContent = 'Page control';
      b.style.cssText = 'position:fixed;top:50%;left:50%;';
      b.dataset.clicks = '0';
      b.addEventListener('click', () => { b.dataset.clicks = String(Number(b.dataset.clicks) + 1); });
      document.body.append(b);
    })()`);

    await leatherRequest(page);
    await ownRoundTrip(page);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(OUT_DIR, 'leather-notice.png') });
    await expect(notice(page)).toBeVisible();
    await expect(notice(page).locator('.text')).toHaveText(NOTICE_TEXT);

    await page.locator('#page-control').click();
    await expect(page.locator('#page-control')).toHaveAttribute('data-clicks', '1');
  });

  test('no Leather request, no notice', async ({ page, extensionId, onboardingPage }) => {
    await openTestPage(page, extensionId, () => onboardingPage.signInWithTestAccount(extensionId));
    await ownRoundTrip(page);
    await expect(page.locator('[data-cat21-leather-notice]')).toHaveCount(0);
  });

  test('"×" closes it for this page load only', async ({ page, extensionId, onboardingPage }) => {
    await openTestPage(page, extensionId, () => onboardingPage.signInWithTestAccount(extensionId));
    await leatherRequest(page);
    await notice(page).getByRole('button', { name: 'Close' }).click();
    await expect(page.locator('[data-cat21-leather-notice]')).toHaveCount(0);

    await page.reload({ waitUntil: 'networkidle' });
    await leatherRequest(page);
    await expect(notice(page)).toBeVisible();
  });

  test('"Don\'t show again" holds across a reload', async ({
    page,
    extensionId,
    onboardingPage,
  }) => {
    await openTestPage(page, extensionId, () => onboardingPage.signInWithTestAccount(extensionId));
    await leatherRequest(page);
    await notice(page).getByRole('button', { name: "Don't show again" }).click();
    await expect(page.locator('[data-cat21-leather-notice]')).toHaveCount(0);

    await page.reload({ waitUntil: 'networkidle' });
    await leatherRequest(page);
    await ownRoundTrip(page);
    await expect(page.locator('[data-cat21-leather-notice]')).toHaveCount(0);
  });
});
