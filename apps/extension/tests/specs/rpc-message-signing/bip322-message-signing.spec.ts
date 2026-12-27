import { BrowserContext, Page } from '@playwright/test';
// HACK -- Cat21: both buttons close the window (see clickThatClosesPopup).
import { clickThatClosesPopup } from '@tests/click-that-closes-popup';
import { followRequests, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
// HACK -- Cat21: "Sign" waits for the end of what is signed.
import { seeToEnd } from '@tests/fixtures/see-to-end';
// HACK -- Cat21: the way to the test site.
import { openTestSite } from '@tests/fixtures/test-site';
import { EndOfRequestSelectors } from '@tests/selectors/requests.selectors';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

test.describe('Message signing', () =>
  test.describe('BIP-322 message signing', () => {
    test.beforeEach(async ({ context, extensionId, globalPage, onboardingPage, page }) => {
      // HACK -- Cat21: the sign-in, and a window whose requests have their answers.
      test.slow();
      followRequests(context);
      await globalPage.setupAndUseApiCalls(extensionId);
      await onboardingPage.signInWithTestAccount(extensionId);
      await connectSite(context);
      await waitForOpenRequests(page, []);
      // HACK -- Cat21: ready once the wallet's provider is there. Upstream:
      // await page.goto('localhost:3000', { waitUntil: 'networkidle' });
      await openTestSite(page);
    });

    function clickActionButton(context: BrowserContext) {
      return async (buttonToPress: 'Cancel' | 'Sign') => {
        const popup = await context.waitForEvent('page');
        const btn = popup.locator(`text="${buttonToPress}"`);
        /* HACK -- Cat21: the window closes in the click, which can end before the click has
           its own answer, and with no request under way. Upstream:
        await btn.click(); */
        await btn.waitFor();
        if (buttonToPress === 'Sign') await seeToEnd(popup, EndOfRequestSelectors.SignMessage);
        await waitForOpenRequests(popup, []);
        await clickThatClosesPopup(popup, btn);
      };
    }

    function initiateMessageSigning(page: Page) {
      return async (message: string) =>
        page.evaluate(
          message =>
            (window as any).LeatherProvider.request('signMessage', {
              message,
              paymentType: 'p2wpkh',
            }).catch((e: unknown) => e),
          message
        );
    }

    test('Signature approved', async ({ page, context }) => {
      const [result] = await Promise.all([
        initiateMessageSigning(page)('test'),
        clickActionButton(context)('Sign'),
      ]);

      // ID is random, removed so we can test known values
      delete result.id;

      test.expect(result).toEqual({
        jsonrpc: '2.0',
        result: {
          signature:
            'AkcwRAIgBt6EMsCmR5Wy3NL1mDhviAddDFFSVK7EMNV4Z6fOfsECIGsXBBT2x8sMtBJFvjQwuf5BFMQqbFqGZzQRWy0/V2IhASEDA0e+UAqLJwegDnV2wMUnokfN3G6DY+5RFHuOQ7WQuqk=',
          address: 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq',
          message: 'test',
        },
      });
    });

    test('Signature rejected', async ({ page, context }) => {
      const [result] = await Promise.all([
        initiateMessageSigning(page)('test'),
        clickActionButton(context)('Cancel'),
      ]);

      delete result.id;

      test.expect(result).toEqual({
        jsonrpc: '2.0',
        error: {
          code: 4001,
          message: 'User rejected request',
        },
      });
    });
  }));
