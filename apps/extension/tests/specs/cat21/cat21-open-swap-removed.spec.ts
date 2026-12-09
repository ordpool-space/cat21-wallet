import { expect } from '@playwright/test';

import { test } from '../../fixtures/fixtures';

/**
 * Real-extension proof that the wallet has no swap: a website asking for
 * `openSwap` gets the answer an unknown method gets (JSON-RPC -32601, method
 * not found), and no window opens.
 */
test.describe('openSwap', () => {
  test('is answered like an unknown method and opens no window', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.goto('localhost:3000', { waitUntil: 'networkidle' });

    let windowsOpened = 0;
    context.on('page', () => {
      windowsOpened += 1;
    });

    // Evaluated in the page as a website would call it: the provider object
    // exists there only, so the call is written as page script.
    function ask(method: string) {
      return page.evaluate(
        `window.LeatherProvider.request(${JSON.stringify(method)}, { base: 'BTC' }).catch(e => e)`
      );
    }

    const swap = await ask('openSwap');
    const unknown = await ask('noSuchMethod');

    expect(swap).toMatchObject({ jsonrpc: '2.0', error: { code: -32601 } });
    expect(unknown).toMatchObject({ jsonrpc: '2.0', error: { code: -32601 } });
    expect(windowsOpened).toBe(0);
  });
});
