import { expect } from '@playwright/test';

import { test } from '../../fixtures/fixtures';

test('a removed wallet is gone when its page closes right after the click', async ({
  context,
  page,
  extensionId,
  homePage,
  onboardingPage,
}) => {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const other = await context.newPage();
  await other.goto(`chrome-extension://${extensionId}/debug.html`);
  function readStored() {
    return other.evaluate(async () => {
      const local = await chrome.storage.local.get('persist:root');
      const root = JSON.stringify(local);
      const session = await chrome.storage.session.get(null);
      return { hasSeed: root.includes('encryptedSecretKey'), session: Object.keys(session) };
    });
  }
  const before = await readStored();
  expect(before.hasSeed).toBe(true);
  expect(before.session).toEqual(expect.arrayContaining(['encryptionKey', 'walletUnlocked']));

  await homePage.clickSettingsButton();
  await homePage.signOutSettingsListItem.click();
  await homePage.signOutConfirmHasBackupCheckbox.click();
  await homePage.signOutConfirmPasswordDisable.click();
  // The click and the end of the page in one step.
  await homePage.signOutDeleteWalletBtn.evaluate(button => {
    if (!(button instanceof HTMLElement)) throw new Error('The button is no element of the page');
    button.click();
    window.close();
  });
  await expect.poll(readStored).toEqual({ hasSeed: false, session: [] });
});
