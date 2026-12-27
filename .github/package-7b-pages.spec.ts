import { expect } from '@playwright/test';
import path from 'node:path';

import { followRequests, waitForOpenRequests } from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';
import { takeUxPicture } from '../../fixtures/ux-picture';

/** The two pages that main has too, from the build of main and from the one of this head. */
for (const build of ['main', 'head']) {
  test.describe(build, () => {
    test.use({ extensionPath: path.resolve(`dist-${build}`) });
    for (const name of ['damaged', 'unreadable']) {
      test(`${name} at 360`, async ({ context, extensionId, globalPage, onboardingPage, page }) => {
        test.slow();
        followRequests(context);
        await globalPage.setupAndUseApiCalls(extensionId);
        await onboardingPage.signInWithPublicTestWallet(extensionId);
        await waitForOpenRequests(page, []);
        await page.goto('about:blank');
        const [worker] = context.serviceWorkers();
        await worker.evaluate(async isDamaged => {
          const { 'persist:root': root } = await chrome.storage.local.get('persist:root');
          const [id] = root.softwareKeys.ids;
          const entities = { [id]: { type: 'software', id } };
          const damaged = { ...root, softwareKeys: { ...root.softwareKeys, entities } };
          await chrome.storage.local.set({ 'persist:root': isDamaged ? damaged : 'no state' });
        }, name === 'damaged');
        await page.setViewportSize({ width: 360, height: 640 });
        await page.goto(`chrome-extension://${extensionId}/index.html`);
        await expect(page.getByRole('alert')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
        await takeUxPicture(page, `today-${name}-360-${build}`);
      });
    }
  });
}
