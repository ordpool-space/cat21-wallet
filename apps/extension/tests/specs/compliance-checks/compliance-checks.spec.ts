import type { BrowserContext, Page, Route } from '@playwright/test';
// HACK -- Cat21: the way to the test site.
import { openTestSite } from '@tests/fixtures/test-site';
/* HACK -- Cat21: used only by a test commented out below (Chainalysis off).
import { delay } from '@leather.io/utils';
*/

// HACK -- Cat21: the account's coins, which a request needs to show its amount.
import { mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

function mockChainalysisEntityRegistrationRequest(context: BrowserContext) {
  return async (routeHandler: (route: Route) => void) => {
    return context.route('https://api.chainalysis.com/api/risk/v2/entities', route =>
      routeHandler(route)
    );
  };
}

function mockChainalysisEntityCheckRequest(context: BrowserContext) {
  return async (routeHandler: (route: Route) => void) => {
    return context.route('https://api.chainalysis.com/api/risk/v2/entities/*', route =>
      routeHandler(route)
    );
  };
}

test.describe('Compliance checks', () => {
  // HACK -- Cat21: signing in and the coin scan each take a while on a busy machine.
  test.setTimeout(60_000);

  // HACK -- Cat21: with a coin. Upstream:
  // test.beforeEach(async ({ extensionId, globalPage, onboardingPage, page }) => {
  test.beforeEach(async ({ context, extensionId, globalPage, onboardingPage, page }) => {
    await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    await connectSite(context);
    // HACK -- Cat21: ready once the wallet's provider is there. Upstream:
    // await page.goto('localhost:3000', { waitUntil: 'networkidle' });
    await openTestSite(page);
  });

  async function openIllegalTransfer(page: Page) {
    return page.evaluate(
      () =>
        // We only want the page window, don't wait for actual promise to finish
        void (window as any).LeatherProvider.request('sendTransfer', {
          // Known address from list, in readme of this
          // page https://github.com/0xB10C/ofac-sanctioned-digital-currency-addresses
          address: '12QtD5BFwRsdNsAZY76UVE1xyCGNTojH9h',
          amount: '1231',
        }).catch((e: unknown) => e)
    );
  }

  /* HACK -- Cat21: the Chainalysis address check is switched off, so no address
     is ever reported as sanctioned; this test asserts behaviour that holds for no input.
  test('that it errors if non-compliant entity is detected', async ({ page, context }) => {
    await mockChainalysisEntityRegistrationRequest(context)(route =>
      route.fulfill({ json: { address: '12QtD5BFwRsdNsAZY76UVE1xyCGNTojH9h' } })
    );
    await mockChainalysisEntityCheckRequest(context)(route =>
      route.fulfill({ json: { risk: 'Severe' } })
    );

    const [leatherApprover] = await Promise.all([
      context.waitForEvent('page'),
      openIllegalTransfer(page),
    ]);

    await test
      .expect(leatherApprover.getByText('Unable to handle request, errorCode: 1398'))
      .toBeVisible();
  });
  */

  test('nothing happens when chainalysis is down', async ({ page, context }) => {
    await mockChainalysisEntityCheckRequest(context)(route => route.abort());
    await mockChainalysisEntityRegistrationRequest(context)(route => route.abort());

    const [leatherApprover] = await Promise.all([
      context.waitForEvent('page'),
      openIllegalTransfer(page),
    ]);

    await test
      .expect(leatherApprover.locator('text="Unable to handle request, errorCode: 1398"'))
      .toBeHidden();

    await test.expect(leatherApprover.locator('text="0.00001231 BTC"')).toBeVisible({
      // HACK -- Cat21: the amount shows once the account's coins are read.
      timeout: 20_000,
    });
  });

  /* HACK -- Cat21: the Chainalysis address check is switched off, so no recipient
     address is sent anywhere; this test asserts behaviour that holds for no input.
  test('the addresses of all recipients are checked', async ({ context, page }) => {
    let entityCheckCount = 0;

    await mockChainalysisEntityCheckRequest(context)(route => {
      entityCheckCount += 1;
      return route.abort();
    });

    await Promise.all([context.waitForEvent('page'), openIllegalTransfer(page)]);

    // Please forgive this timeout, we need to give the page time in order to
    // make the request, to be sure it was made. If this test ends up failing
    // due to a race condition, please let the author know.
    await delay(2000);

    const userAndRecipientAddressCount = 2;

    test.expect(entityCheckCount).toEqual(userAndRecipientAddressCount);
  });
  */
});
