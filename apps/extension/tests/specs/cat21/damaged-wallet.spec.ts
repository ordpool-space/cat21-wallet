import { type BrowserContext, expect } from '@playwright/test';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { followRequests, waitForOpenRequests } from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';
import { takeUxPicture } from '../../fixtures/ux-picture';

/*
 * A stored wallet that is damaged can be removed on the page that says so. The storage of the
 * browser and the service worker are the real ones; the encrypted Secret Key is taken out.
 */
async function damageStored(context: BrowserContext) {
  const [worker] = context.serviceWorkers();
  await worker.evaluate(async () => {
    const { 'persist:root': root } = await chrome.storage.local.get('persist:root');
    const [id] = root.softwareKeys.ids;
    const entities = { [id]: { type: 'software', id } };
    const softwareKeys = { ...root.softwareKeys, entities };
    await chrome.storage.local.set({ 'persist:root': { ...root, softwareKeys } });
  });
}

function readStored(context: BrowserContext) {
  const [worker] = context.serviceWorkers();
  return worker.evaluate(async () => Object.keys(await chrome.storage.local.get('persist:root')));
}

test('a damaged wallet goes once the person signs out, and the welcome page follows', async ({
  context,
  extensionId,
  globalPage,
  onboardingPage,
  page,
}) => {
  followRequests(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithPublicTestWallet(extensionId);
  await waitForOpenRequests(page, []);
  await page.goto('about:blank');
  await damageStored(context);

  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await expect(page.getByRole('alert')).toContainText('is damaged');
  await takeUxPicture(page, 'damaged-wallet');
  expect(await readStored(context)).toEqual(['persist:root']);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await takeUxPicture(page, 'damaged-wallet-sign-out');
  await page.getByTestId(SettingsSelectors.SignOutConfirmHasBackupCheckbox).click();
  await page.getByTestId(SettingsSelectors.SignOutConfirmPasswordDisable).click();
  await page.getByTestId(SettingsSelectors.BtnSignOutActuallyDeleteWallet).click();
  await expect(page.getByTestId(OnboardingSelectors.SignInLink)).toBeVisible();
});
