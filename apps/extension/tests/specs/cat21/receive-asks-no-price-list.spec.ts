import { expect } from '@playwright/test';
import { HomePageSelectors } from '@tests/selectors/home.selectors';

import { test } from '../../fixtures/fixtures';

/** The hosts the wallet asks for the account itself: its coins, its cats and the price. */
const accountHosts = ['api.ordpool.space', 'ord.cat21.space'];

test('Receive shows the addresses and asks no host but those of the account', async ({
  context,
  page,
  extensionId,
  homePage,
  onboardingPage,
}) => {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await expect(page.getByTestId(HomePageSelectors.ReceiveCryptoAssetBtn)).toBeVisible();

  const asked = new Set<string>();
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol === 'https:' || url.protocol === 'http:') asked.add(url.hostname);
  });

  await homePage.goToReceiveDialog();
  await expect(page.getByTestId(HomePageSelectors.ReceiveBtcNativeSegwitQrCodeBtn)).toBeVisible();
  await expect(page.getByTestId(HomePageSelectors.ReceiveBtcTaprootQrCodeBtn)).toBeVisible();
  await page.getByTestId(HomePageSelectors.ReceiveCollectiblesTab).click();
  await page.getByTestId(HomePageSelectors.ReceiveAssetsTab).click();
  await page.waitForLoadState('networkidle');

  expect([...asked].filter(host => !accountHosts.includes(host))).toEqual([]);
});
