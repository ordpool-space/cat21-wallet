import { type Page, expect } from '@playwright/test';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { RouteUrls } from '@shared/route-urls';

import { test } from '../../fixtures/fixtures';

function backupButton(page: Page) {
  return page.getByTestId(OnboardingSelectors.BackUpSecretKeyBtn);
}
function words(page: Page) {
  return page.getByTestId(OnboardingSelectors.SecretKey);
}
const hidden = Array(24).fill('******');

async function createNew(page: Page) {
  await page.getByTestId(OnboardingSelectors.SignUpBtn).click();
  await page.waitForURL(`**${RouteUrls.BackUpSecretKey}`);
  await expect(words(page)).toHaveText(hidden);
  await expect(backupButton(page)).toBeDisabled();
}
async function show(page: Page) {
  await page.getByTestId(SettingsSelectors.ShowSecretKeyBtn).click();
  await expect(words(page)).not.toHaveText(hidden);
  await expect(backupButton(page)).toBeEnabled();
  return words(page).allInnerTexts();
}

test.describe('the backup button is ready once the Secret Key was shown', () => {
  test.beforeEach(async ({ extensionId, globalPage, page }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    // Whatever settings a new wallet starts with, the monitor opens no WebSocket in this test.
    await page.evaluate(() => window.debug.keepNotificationsOff());
  });

  test('and the wallet has the words of the page it was pressed on', async ({
    homePage,
    onboardingPage,
    page,
  }) => {
    test.slow();
    await createNew(page);
    const begunFirst = await show(page);
    await backupButton(page).click();
    await page.waitForURL(`**${RouteUrls.SetPassword}`);
    const back = page.getByTestId(SharedComponentsSelectors.HeaderBackBtn);
    await back.click();
    await page.waitForURL(`**${RouteUrls.BackUpSecretKey}`);
    await back.click();

    await createNew(page);
    // The address of the page for the password leads back to the button.
    await page.evaluate(route => {
      window.location.hash = `#${route}`;
    }, RouteUrls.SetPassword);
    await page.waitForURL(`**${RouteUrls.BackUpSecretKey}`);
    await expect(backupButton(page)).toBeDisabled();
    const shown = await show(page);
    expect(shown).not.toEqual(begunFirst);
    await backupButton(page).click();
    await onboardingPage.setPassword();
    await homePage.waitForHomePageReady();

    await homePage.lock();
    await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
    await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
    await homePage.waitForHomePageReady();
    await page.evaluate(route => {
      window.location.hash = `#${route}`;
    }, RouteUrls.ViewSecretKey);
    await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
    await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
    await page.getByTestId(SettingsSelectors.ShowSecretKeyBtn).click();
    await expect(words(page)).toHaveText(shown);
  });

  for (const route of [RouteUrls.BackUpSecretKey, RouteUrls.SetPassword]) {
    test(`and waits after a reload at ${route}`, async ({ page }) => {
      await createNew(page);
      const before = await show(page);
      if (route === RouteUrls.SetPassword) {
        await backupButton(page).click();
        await page.waitForURL(`**${route}`);
      }
      await page.reload();
      await createNew(page);
      expect(await show(page)).not.toEqual(before);
    });
  }

  test('or copied, once the browser did that', async ({ page }) => {
    await createNew(page);
    const copy = page.getByTestId(SettingsSelectors.CopyKeyToClipboardBtn);
    await page.evaluate(() => {
      Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    });
    await copy.click();
    await expect(copy).toHaveText('Copy');
    await expect(backupButton(page)).toBeDisabled();
    await page.evaluate(() => Reflect.deleteProperty(document, 'execCommand'));
    await copy.click();
    await expect(copy).toHaveText('Copied!');
    await expect(backupButton(page)).toBeEnabled();
    await expect(words(page)).toHaveText(hidden);
  });
});
