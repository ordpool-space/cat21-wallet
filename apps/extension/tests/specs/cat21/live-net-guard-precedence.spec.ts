import { chromium, expect, test } from '@playwright/test';
import { GlobalPage } from '@tests/page-object-models/global.page';

import { installLiveNetStubs } from '../../fixtures/live-net-stubs';

/**
 * The live-network guard is a context route, and a page route takes precedence
 * over a context route. A page route that continues a request therefore sends
 * it to the network past the guard. `GlobalPage.routeApiCalls`, the route setup
 * the upstream specs run, must leave every request it does not answer to the
 * guard, so an unmocked request is aborted and reported as unstubbed.
 *
 * The probe goes to 127.0.0.2, a loopback address the guard counts as remote:
 * if a route continues it, it fails on this machine and never reaches another
 * one. No extension is loaded, so nothing else makes requests.
 */
test.describe('live-network guard precedence', () => {
  test('an unmocked request under the upstream route setup reaches the guard, not the network', async () => {
    const overrideExe = process.env.PW_CHROMIUM_EXE || undefined;
    const browser = await chromium.launch(overrideExe ? { executablePath: overrideExe } : {});
    try {
      const context = await browser.newContext();
      const unstubbed: string[] = [];
      const served: string[] = [];
      await installLiveNetStubs(
        context,
        key => unstubbed.push(key),
        stubKey => served.push(stubKey)
      );
      const page = await context.newPage();
      await new GlobalPage(page).routeApiCalls();

      // The second probe's URL matches the mocks' `/chrome-extension/` route.
      const outcomes = await page.evaluate(async () => {
        async function probe(url: string) {
          try {
            await fetch(url);
            return 'answered';
          } catch {
            return 'failed';
          }
        }
        return [
          await probe('http://127.0.0.2:9/guard-probe'),
          await probe('http://127.0.0.2:9/chrome-extension-probe'),
        ];
      });

      expect(outcomes).toEqual(['failed', 'failed']);
      expect(unstubbed).toEqual([
        'GET 127.0.0.2 /guard-probe',
        'GET 127.0.0.2 /chrome-extension-probe',
      ]);
      expect(served).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});
