import { TEST_PASSWORD } from '@tests/mocks/constants';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { issuesPageUrl } from '@shared/issues-page';

import { test } from '../../fixtures/fixtures';

test.describe('Settings menu', () => {
  test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
  });

  // HACK -- Cat21: the page is not opened, since the browser asks for its host by
  // itself before a route can answer. What the wallet opens is read instead.
  // Upstream waits for the popup and compares its address.
  test('that menu item takes user to support page', async ({ page, settingsPage }) => {
    await settingsPage.openSettingsPage();
    const opened = await page.evaluateHandle(() => {
      const calls: unknown[][] = [];
      window.open = (...call) => {
        calls.push(call);
        return null;
      };
      return calls;
    });

    await page.getByTestId(SettingsSelectors.GetSupportMenuItem).click();

    await test.expect
      .poll(() => opened.jsonValue())
      .toEqual([[issuesPageUrl, '_blank', 'noopener,noreferrer']]);
  });

  test('that menu item can perform sign out', async ({ homePage, onboardingPage }) => {
    await homePage.signOut();
    const button = onboardingPage.page.getByTestId(OnboardingSelectors.SignUpBtn);
    test.expect(button).toBeTruthy();
  });

  test('that menu item can lock and unlock the extension', async ({ homePage, page }) => {
    await homePage.lock();

    await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
    await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();

    const displayName = await page
      .getByTestId(SettingsSelectors.CurrentAccountDisplayName)
      .innerText();

    test.expect(displayName).toEqual('Account 1');
  });

  test('that menu item allows viewing and saving secret key to clipboard', async ({
    page,
    settingsPage,
  }) => {
    await settingsPage.openViewSecretKeyPage();
    await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
    await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
    await page.getByTestId(SettingsSelectors.CopyKeyToClipboardBtn).click();

    // HACK -- Cat21: the page asks for the lock before it copies, so the text comes after a
    // moment. Upstream reads it at once.
    await test
      .expect(page.getByTestId(SettingsSelectors.CopyKeyToClipboardBtn))
      .toContainText('Copied!');
  });

  // HACK -- Cat21: the wallet is for mainnet (ADR-7), so the menu offers no other
  // network. Upstream changes to testnet4 here.
  test('that the menu offers no change of the network', async ({ settingsPage, page }) => {
    await settingsPage.openSettingsPage();
    await test.expect(page.getByTestId(SettingsSelectors.GetSupportMenuItem)).toBeVisible();
    await test.expect(page.getByTestId(SettingsSelectors.ChangeNetworkAction)).toHaveCount(0);
  });

  test('that menu item can toggle privacy', async ({ page, homePage }) => {
    const visibleBalanceText = await homePage.page
      .getByTestId(SharedComponentsSelectors.AccountCardBalanceText)
      .innerText();
    test.expect(visibleBalanceText).toBeTruthy();

    await homePage.clickSettingsButton();
    await page.getByTestId(SettingsSelectors.TogglePrivacy).click();

    await test
      .expect(homePage.page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText))
      .toContainText('***');
  });
});
