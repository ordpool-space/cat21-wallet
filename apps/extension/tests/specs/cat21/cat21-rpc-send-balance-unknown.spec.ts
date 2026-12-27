import { expect } from '@playwright/test';
import { clickThatClosesPopup } from '@tests/click-that-closes-popup';
import { openTestSite } from '@tests/fixtures/test-site';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

const RECIPIENT = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';

/**
 * Real-extension proof that a site's send request is not offered against an
 * unread balance, and that "Reject" answers the site exactly as the request
 * window's Cancel does (JSON-RPC 4001, "User rejected request"). Every
 * address lookup of the account's coin read (`/api/address/<a>/txs` and
 * `/utxo`, which the balance is summed from) answers 503 for the whole test.
 */
test.describe('A site send request with an unread balance', () => {
  test('shows "Balance unknown" and rejects the request on "Reject"', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await context.route('**/api/address/**', route =>
      route.fulfill({ status: 503, body: 'unavailable' })
    );

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await connectSite(context);
    await openTestSite(page);

    const popupOpened = context.waitForEvent('page');
    // Evaluated in the page as a website would call it: the provider object
    // exists there only, so the call is written as page script.
    const request = JSON.stringify({
      recipients: [{ address: RECIPIENT, amount: '800' }],
      network: 'mainnet',
    });
    const answer = page.evaluate(
      `window.LeatherProvider.request('sendTransfer', ${request}).catch(e => e)`
    );
    const popup = await popupOpened;

    // The capture is taken at the 390px width of the request window.
    await popup.setViewportSize({ width: 390, height: 600 });
    const notice = popup.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown);
    await expect(notice).toBeVisible({ timeout: 20_000 });
    await expect(popup.getByText('Approve', { exact: true })).toHaveCount(0);
    await popup.screenshot({
      path: path.join(OUT_DIR, 'guthaben-unbekannt-website-anfrage-nachher.png'),
    });

    await clickThatClosesPopup(popup, popup.getByTestId(SendCryptoAssetSelectors.BtcBalanceReject));
    const result = await answer;
    expect(result).toMatchObject({
      jsonrpc: '2.0',
      error: { code: 4001, message: 'User rejected request' },
    });
  });
});
