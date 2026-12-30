import { expect } from '@playwright/test';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';

for (const { name, sats, text } of [
  { name: 'small', sats: 50_000, text: '50 000 sats' },
  { name: 'large', sats: 123_456_789_012, text: '1 234.56789012 BTC' },
]) {
  test(`pictures of the recipient list with a ${name} balance`, async ({
    context,
    extensionId,
    homePage,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(120_000);
    await mockPlainSendAccount(context, [paymentCoin('a1', sats)]);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    fs.mkdirSync(dir, { recursive: true });
    await page.setViewportSize({ width: 360, height: 760 });
    await homePage.goToSendFromTransfer();
    await page
      .getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage)
      .getByTestId(CoreAssetSelectors.BtcAsset)
      .click();
    await expect(page.getByTestId(SendCryptoAssetSelectors.SendForm)).toBeVisible(requestReady);
    await page.getByTestId(SendCryptoAssetSelectors.RecipientChooseAccountButton).click();
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 760 });
      await expect(page.getByTestId('active-send-balance')).toContainText(text, requestReady);
      await expect(page.getByTestId('active-send-balance-dollars')).toContainText('$');
      await page.screenshot({
        path: path.join(dir, `recipients-balance-${name}-${width}.png`),
        animations: 'disabled',
      });
    }
    await waitForOpenRequests(page, []);
  });
}
