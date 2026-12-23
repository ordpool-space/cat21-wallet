import { type BrowserContext, type Page, expect } from '@playwright/test';
import { capturedPriceDay } from '@tests/mocks/mock-market-data';
import { mockMixedInputBitcoinTransactions } from '@tests/mocks/mock-mixed-input-btc-tx';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';
import { withPresentTime } from '../../fixtures/live-net-stubs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

// The address limiter starts 50 lookups in 10 s, and one account's scan asks about 85
// addresses: a read behind a running scan waits for at most one more window.
const loaded = { timeout: 15_000 };

// The test's own time, as the end of the wait for the scan.
test.setTimeout(120_000);

/** Waits until the scan of the account ended: Home shows an amount, or that it has none. */
async function scanEnded(page: Page) {
  await page
    .getByTestId(HomePageSelectors.AvailableBalance)
    .or(page.getByTestId(`${HomePageSelectors.AvailableBalance}-unknown`))
    .waitFor({ timeout: 0 });
}

/** The price read answers 503 until `arrives` is called. */
async function withoutPrice(context: BrowserContext) {
  let answers = false;
  await context.route('**/api/v1/prices', route =>
    answers
      ? route.fulfill({
          contentType: 'application/json',
          body: withPresentTime(capturedPriceDay.prices),
        })
      : route.fulfill({ status: 503, body: 'unavailable' })
  );
  // The price a day earlier, which the 24h change is read from.
  await context.route('**/api/v1/historical-price**', route =>
    route.fulfill({
      contentType: 'application/json',
      body: withPresentTime(capturedPriceDay.dayBefore, 24 * 60 * 60),
    })
  );
  return {
    arrives() {
      answers = true;
    },
  };
}

/** Where "Send" stands on the Bitcoin page, and how tall the page is. */
async function bitcoinPageLayout(page: Page) {
  const send = await page.getByTestId(TokenDetailsSelectors.TokenDetailsSendButton).boundingBox();
  const content = await page.getByTestId(TokenDetailsSelectors.TokenDetailsContainer).boundingBox();
  return { sendTop: send?.y, contentHeight: content?.height };
}

async function capture(page: Page, name: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
}

/**
 * Real-extension proof that without a BTC price only the dollars are missing:
 * Home, the account list, the Bitcoin page and the activity show their
 * bitcoin amounts and no dollar sign. A price that arrives moves nothing on
 * the Bitcoin page.
 */
test.describe('The wallet without a BTC price', () => {
  test('shows its amounts in bitcoin on Home, per account, on the Bitcoin page and in the activity', async ({
    context,
    page,
    extensionId,
    homePage,
    onboardingPage,
  }) => {
    await context.clock.install();
    const price = await withoutPrice(context);
    await mockMixedInputBitcoinTransactions(page);
    await page.setViewportSize({ width: 390, height: 760 });
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);

    await scanEnded(page);
    await expect(page.getByTestId(HomePageSelectors.AvailableBalance)).toContainText('BTC');
    await expect(page.locator('body')).not.toContainText('$');
    await capture(page, 'ohne-kurs-startseite');

    await page.getByTestId(SettingsSelectors.SigningAccountCard).click();
    await expect(page.getByTestId('account-total-balance').first()).toContainText('BTC', loaded);
    await expect(page.locator('body')).not.toContainText('$');
    await capture(page, 'ohne-kurs-konten');
    await page.keyboard.press('Escape');

    await homePage.clickActivityTab();
    const activityList = page.getByTestId(ActivitySelectors.ActivityList);
    await expect(activityList.getByText('-0.00401')).toBeVisible(loaded);
    await expect(page.locator('body')).not.toContainText('$');
    await capture(page, 'ohne-kurs-aktivitaet');

    await homePage.clickTokensTab();
    await homePage.assetList.getByTestId(CoreAssetSelectors.BtcAsset).click();
    await expect(page.getByTestId('token-details-price')).toContainText('Unknown', loaded);
    await expect(page.getByTestId('token-overview-amount')).toContainText('BTC');
    await expect(page.locator('body')).not.toContainText('$');
    await capture(page, 'ohne-kurs-bitcoin');

    const before = await bitcoinPageLayout(page);
    expect(before.sendTop).toBeGreaterThan(0);
    price.arrives();
    // A failed price read is repeated after one minute.
    await context.clock.fastForward('01:05');
    await expect(page.getByTestId(TokenDetailsSelectors.TokenOverviewFiatAmount)).toContainText(
      '$'
    );
    await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsPriceChange)).toContainText(
      '0.53%'
    );
    expect(await bitcoinPageLayout(page)).toEqual(before);
    await capture(page, 'mit-kurs-bitcoin');
  });
});

/**
 * Real-extension proof that an activity the wallet could not read says so and
 * can be read again, instead of reading like an account with no activity.
 */
test.describe('An activity that could not be read', () => {
  test('says so, and shows the entries after "Try again"', async ({
    page,
    extensionId,
    homePage,
    onboardingPage,
  }) => {
    await mockMixedInputBitcoinTransactions(page);
    let answers = false;
    await page.route('**/api/address/**', route =>
      answers ? route.fallback() : route.fulfill({ status: 503, body: 'unavailable' })
    );
    await page.setViewportSize({ width: 390, height: 760 });
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);

    await scanEnded(page);
    await homePage.clickActivityTab();
    const notRead = page.getByTestId('activity-not-read');
    await expect(notRead).toContainText('Your activity could not be read.', loaded);
    await expect(page.getByText('No activity yet')).toHaveCount(0);
    await capture(page, 'aktivitaet-nicht-lesbar');

    answers = true;
    await page.getByTestId('activity-not-read-retry').click();
    await expect(
      page.getByTestId(ActivitySelectors.ActivityList).getByText('-0.00401')
    ).toBeVisible(loaded);
    await expect(notRead).toHaveCount(0);
  });
});
