import { expect } from '@playwright/test';
import { openTestSite } from '@tests/fixtures/test-site';

import { test } from '../../fixtures/fixtures';

/**
 * The wallet listens on a request channel of its own, not on the `request`
 * DOM event Leather's inpage script fires. With real Leather installed next to
 * it, a page's Leather request would otherwise reach both wallets, and a
 * `sendTransfer` approved twice would pay twice.
 *
 * A page fires a raw Leather `request` event, then asks through
 * `window.Cat21Provider`. The content script forwards in order, so a relayed
 * raw event would be answered before the provider's request resolves.
 */
test.describe('request channel', () => {
  test('answers its own provider and not a Leather request event', async ({
    page,
    extensionId,
    onboardingPage,
  }) => {
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await openTestSite(page);

    // Evaluated in the page as a website would run it: the providers exist
    // there only, so the call is written as page script.
    const result = await page.evaluate(`(async () => {
      const answered = [];
      window.addEventListener('message', event => {
        const data = event.data;
        if (data && typeof data === 'object' && data.jsonrpc === '2.0' && data.id) {
          answered.push(data.id);
        }
      });
      document.dispatchEvent(
        new CustomEvent('request', {
          detail: { jsonrpc: '2.0', id: 'leather-channel-request', method: 'getInfo', params: {} },
        })
      );
      const own = await window.Cat21Provider.request('getInfo');
      return { ownAnswered: own.id, answered };
    })()`);

    expect(result).toMatchObject({
      answered: expect.not.arrayContaining(['leather-channel-request']),
    });
    expect(result).toMatchObject({ ownAnswered: expect.any(String) });
  });
});
