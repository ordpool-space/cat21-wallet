import { expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { HomePageSelectors } from '@tests/selectors/home.selectors';

import { test } from '../../fixtures/fixtures';

/**
 * A sign-in through the onboarding screens resets the wallet state
 * (`resetWallet`), which brings every setting back to its default, notifications
 * on. The page object keeps them off across that reset, so the service
 * worker's transaction monitor opens no WebSocket, and the fixture's check of
 * the monitor's socket list passes. Without that, this test fails at teardown
 * with the WebSocket the monitor tried.
 */
test('a sign-in through the onboarding screens leaves notifications off', async ({
  page,
  extensionId,
  onboardingPage,
}) => {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
  await expect(page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();
  const notifications = await page.evaluate(
    () => window.debug.logStore().settings.isNotificationsEnabled
  );
  expect(notifications).toBe(false);
});
