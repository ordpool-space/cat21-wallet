import { type Locator, type Page, expect } from '@playwright/test';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';

/** The whole text of `place` is inside the window, and nothing of it is cut off. */
async function expectWhole(page: Page, place: Locator, text: string) {
  await expect(place).toContainText(text, requestReady);
  const box = await place.boundingBox();
  expect(box).not.toBeNull();
  const width = page.viewportSize()?.width ?? 0;
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? width) + (box?.width ?? width)).toBeLessThanOrEqual(width);
  expect(await place.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
}

for (const { name, sats, text } of [
  { name: 'small', sats: 1_234, text: '1 234 sats' },
  { name: 'large', sats: 123_456_789_012, text: '1 234.56789012 BTC' },
]) {
  test(`a ${name} balance stands whole on Home and in the list of accounts`, async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(120_000);
    await mockPlainSendAccount(context, [paymentCoin('a1', sats)]);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    fs.mkdirSync(dir, { recursive: true });

    const row = page
      .getByTestId(HomePageSelectors.AssetList)
      .getByTestId(CoreAssetSelectors.BtcAsset);
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 760 });
      await expectWhole(
        page,
        page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText),
        text
      );
      await expectWhole(page, page.getByTestId(HomePageSelectors.AvailableBalance), text);
      await expectWhole(page, row, text);
      await expect(
        page.getByTestId(SharedComponentsSelectors.AccountCardBalanceDollars)
      ).toContainText('$', requestReady);
      await page.screenshot({
        path: path.join(dir, `home-balance-${name}-${width}.png`),
        animations: 'disabled',
      });

      await page.getByTestId(SettingsSelectors.SigningAccountCard).click();
      const account = page.getByTestId(
        SettingsSelectors.SwitchAccountItemIndex.replace('[index]', '0')
      );
      await expectWhole(page, account, text);
      await page.screenshot({
        path: path.join(dir, `accounts-balance-${name}-${width}.png`),
        animations: 'disabled',
      });
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await waitForOpenRequests(page, []);
  });
}
