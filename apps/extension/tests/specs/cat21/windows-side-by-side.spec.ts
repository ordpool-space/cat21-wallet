import { type Page, expect } from '@playwright/test';
import { followRequests, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { readStoredState } from '@tests/fixtures/stored-state';
import { GlobalPage } from '@tests/page-object-models/global.page';
import { publicTestFingerprint } from '@tests/page-object-models/onboarding.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { test } from '../../fixtures/fixtures';

/* Two real windows of the built extension on one storage. Each has the whole state of the
   wallet, and none reads again what the other one stores. */

/** The balance is read behind the wallet's limiter for address requests, which can take seconds. */
function expectHiddenBalance(page: Page) {
  return expect(page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText)).toHaveText(
    '***',
    { timeout: 30_000 }
  );
}

async function switchHiddenAmounts(page: Page) {
  await page.getByTestId(SettingsSelectors.SettingsMenuBtn).click();
  await page.getByTestId(SettingsSelectors.TogglePrivacy).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(SettingsSelectors.TogglePrivacy)).toHaveCount(0);
}

test('what one window changed stays when another one stores its state', async ({
  context,
  extensionId,
  globalPage,
  onboardingPage,
  page,
}) => {
  test.setTimeout(120_000);
  followRequests(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithPublicTestWallet(extensionId);

  const newer = await context.newPage();
  await new GlobalPage(newer).routeApiCalls();
  await newer.goto(`chrome-extension://${extensionId}/index.html`);
  await expect(newer.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();

  async function stored() {
    const root = await readStoredState(context, extensionId);
    return {
      isPrivateMode: root?.settings?.isPrivateMode,
      isNotificationsEnabled: root?.settings?.isNotificationsEnabled,
      last: root?.chains?.stx?.[publicTestFingerprint]?.highestAccountIndex,
    };
  }
  const before = { isPrivateMode: undefined, isNotificationsEnabled: false, last: 2 };
  await expect.poll(stored).toEqual(before);

  await switchHiddenAmounts(newer);
  await expectHiddenBalance(newer);
  await expect.poll(stored).toEqual({ ...before, isPrivateMode: true });
  // The older window has more accounts now, and stores that.
  await page.evaluate(
    fingerprint => window.debug.setHighestAccountIndex(fingerprint, 4),
    publicTestFingerprint
  );
  await expect.poll(stored).toEqual({ ...before, isPrivateMode: true, last: 4 });
  // The newer one does not know these accounts, and stores another setting.
  await switchHiddenAmounts(newer);
  await expect.poll(stored).toEqual({ ...before, isPrivateMode: false, last: 4 });
  await switchHiddenAmounts(newer);
  await expect.poll(stored).toEqual({ ...before, isPrivateMode: true, last: 4 });

  // What the older window opens with next.
  await waitForOpenRequests(page, []);
  await page.reload();
  await expectHiddenBalance(page);
  await waitForOpenRequests(newer, []);
});
