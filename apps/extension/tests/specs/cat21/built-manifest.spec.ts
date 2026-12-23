import { expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import generateManifest from '../../../scripts/generate-manifest.js';
import { test } from '../../fixtures/fixtures';

/**
 * The manifest webpack wrote, and the one the browser loaded from it.
 * `URL.canParse` (`requester-initial.ts`) is there from Chrome 120 on.
 */
test('the built manifest names Chrome 120 as the oldest one', async ({ page, extensionId }) => {
  const built: unknown = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../dist/manifest.json', import.meta.url)), 'utf8')
  );
  expect(built).toMatchObject({ manifest_version: 3, minimum_chrome_version: '120' });
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  expect(await page.evaluate(() => chrome.runtime.getManifest())).toMatchObject({
    minimum_chrome_version: '120',
  });
});

/** `architecture.spec.ts` compares the generator with the table of servers; this is what webpack made of it. */
test('the built manifest carries the policy and the host permissions of the table', async ({
  page,
  extensionId,
}) => {
  const { content_security_policy, host_permissions } = generateManifest('0.0.0');
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  expect(await page.evaluate(() => chrome.runtime.getManifest())).toMatchObject({
    content_security_policy,
    host_permissions,
  });
});
