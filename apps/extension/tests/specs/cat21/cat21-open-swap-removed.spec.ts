import { type Page, expect } from '@playwright/test';
import { followRequests } from '@tests/fixtures/close-once-answered';
import { expectOnlyWindow, openTestSite } from '@tests/fixtures/test-site';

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
    followRequests(context);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await openTestSite(page);

    const opened: Page[] = [];
    context.on('page', window => opened.push(window));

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
    expect(opened).toHaveLength(0);
    // A window for either request would open before the one of a later request.
    await expectOnlyWindow(page, opened);
  });
});
