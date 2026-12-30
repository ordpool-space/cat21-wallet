import { expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';

import { test } from '../../fixtures/fixtures';
import { readStoredState } from '../../fixtures/stored-state';

/**
 * A sign-in through the onboarding screens resets the wallet state
 * (`resetWallet`), which brings every setting back to its default,
 * notifications off. It goes through the screens itself: the page object's
 * `signInExistingUser` turns notifications off whatever the default is.
 * With notifications on, this test fails at the setting it reads first, and the
 * fixture's check at teardown names the WebSocket the monitor tried.
 */
test('a sign-in through the onboarding screens leaves notifications off', async ({
  page,
  context,
  extensionId,
  onboardingPage,
}) => {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInMnemonicKey(generateMnemonic(wordlist));
  await page.getByTestId(OnboardingSelectors.SignInBtn).click();
  await onboardingPage.setPassword();
  // As long as the test may take: the password is stretched first, slowly on a busy machine.
  await page.getByTestId(HomePageSelectors.HomePageContainer).waitFor();
  const notifications = await page.evaluate(
    () => window.debug.logStore().settings.isNotificationsEnabled
  );
  expect(notifications).toBe(false);
  // The fixture stored them off before there was a wallet, so the wallet has to be there too.
  await expect
    .poll(async () => {
      const stored = await readStoredState(context, extensionId);
      return [stored?.softwareKeys, stored?.settings?.isNotificationsEnabled];
    })
    .toEqual([expect.objectContaining({ ids: [expect.any(String)] }), false]);
  const { addressMonitorStore } = await context
    .serviceWorkers()[0]
    .evaluate(() => chrome.storage.local.get('addressMonitorStore'));
  expect(addressMonitorStore, 'The monitor was given an address').toBeUndefined();
});
