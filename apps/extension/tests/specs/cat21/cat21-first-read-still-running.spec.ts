import { type BrowserContext, type Page, type Route, expect } from '@playwright/test';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';

// Real answer of https://api.ordpool.space, captured 2026-12-08 with curl:
// /api/v1/historical-price?currency=USD&timestamp=1796677204 at 21:41:30Z. The page of bitcoin
// asks for it.
const capturedHistoricalPrice =
  '{"prices":[{"time":1796677200,"USD":47714}],"exchangeRates":{"USDEUR":0.92,"USDGBP":0.77,"USDCAD":1.43,"USDCHF":0.86,"USDAUD":1.52,"USDJPY":161.27}}';

/** Where the test keeps what `followWhatIsShown` finds, on the page's root element. */
const notKnownAttribute = 'data-shown-not-known';

/**
 * Keeps every place that ever said it does not know the balance, or that there is no such page,
 * with the address it was shown at, however short it stood there.
 */
async function followWhatIsShown(context: BrowserContext) {
  await context.addInitScript(attribute => {
    const shown = new Set<string>();
    new MutationObserver(() => {
      for (const element of document.querySelectorAll('[data-testid]')) {
        const name = element.getAttribute('data-testid') ?? '';
        const place = `${name}@${location.hash}`;
        if (!/-unknown$|^token-details-error$/u.test(name) || shown.has(place)) continue;
        shown.add(place);
        document.documentElement.setAttribute(attribute, [...shown].join(' '));
      }
    }).observe(document, { childList: true, subtree: true });
  }, notKnownAttribute);
}

/**
 * The bitcoin API takes its time: from `hold` on, no read of an address has an answer until
 * `answer`. No request of the wallet gives up before, so a read does not fail by itself. From
 * `fail` on, every read of an address fails.
 */
async function serveCoins(context: BrowserContext) {
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await context.addInitScript(() => {
    AbortSignal.timeout = () => new AbortController().signal;
  });
  await context.route('**/api/v1/historical-price**', route =>
    route.fulfill({ contentType: 'application/json', body: capturedHistoricalPrice })
  );
  const held: Route[] = [];
  let api: 'answers' | 'holds' | 'fails' = 'answers';
  await context.route('**/api/address/**', async route => {
    if (api === 'holds') held.push(route);
    else if (api === 'fails') await route.fulfill({ status: 503, body: 'unavailable' });
    else await route.fallback();
  });
  return {
    hold: () => void (api = 'holds'),
    fail: () => void (api = 'fails'),
    reads: () => held.length,
    async answer() {
      api = 'answers';
      // A read that was given up waits for no answer.
      const waiting = held.filter(route => route.request().failure() === null);
      await Promise.all(waiting.map(route => route.fallback()));
    },
  };
}

async function expectNothingSaidUnknown(page: Page) {
  await expect(page.locator('html')).not.toHaveAttribute(notKnownAttribute);
}

test.describe('While the coins are read for the first time', () => {
  test('Home goes on loading when Receive is opened and closed', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(180_000);
    await followWhatIsShown(context);
    const coins = await serveCoins(context);
    coins.hold();

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await expect.poll(() => coins.reads(), requestReady).toBeGreaterThan(0);
    await expectNothingSaidUnknown(page);

    await page.getByTestId(HomePageSelectors.ReceiveCryptoAssetBtn).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const row = page
      .getByTestId(HomePageSelectors.AssetList)
      .getByTestId(CoreAssetSelectors.BtcAsset);
    await expect(row).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(row).toHaveCount(0);

    await coins.answer();
    await expect(row).toContainText('100 000 sats', requestReady);
    await expectNothingSaidUnknown(page);
    await waitForOpenRequests(page, []);
  });

  // The page has "Receive" once its coins are read. A tab that is loaded again keeps the sheet
  // open, and then reads them for the first time behind it.
  test('the page of bitcoin goes on loading when Receive is closed', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(180_000);
    await followWhatIsShown(context);
    const coins = await serveCoins(context);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page
      .getByTestId(HomePageSelectors.AssetList)
      .getByTestId(CoreAssetSelectors.BtcAsset)
      .click(requestReady);
    const overview = page.getByTestId(TokenDetailsSelectors.TokenOverviewAmount);
    await expect(overview).toHaveText('100 000 sats', requestReady);
    await page.getByTestId(TokenDetailsSelectors.TokenDetailsReceiveButton).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await waitForOpenRequests(page, []);

    coins.hold();
    await page.reload();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsLoading)).toBeVisible();
    await expect.poll(() => coins.reads(), requestReady).toBeGreaterThan(0);
    await expectNothingSaidUnknown(page);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(overview).toHaveCount(0);

    await coins.answer();
    await expect(overview).toHaveText('100 000 sats', requestReady);
    await expectNothingSaidUnknown(page);
    await waitForOpenRequests(page, []);
  });

  test('Home goes on loading when an account is chosen that the list still reads', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(180_000);
    await followWhatIsShown(context);
    const coins = await serveCoins(context);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    const row = page
      .getByTestId(HomePageSelectors.AssetList)
      .getByTestId(CoreAssetSelectors.BtcAsset);
    await expect(row).toContainText('100 000 sats', requestReady);
    await waitForOpenRequests(page, []);

    coins.hold();
    const selector = page.getByTestId(SettingsSelectors.SigningAccountCard);
    await selector.click();
    const second = page.getByTestId(
      SettingsSelectors.SwitchAccountItemIndex.replace('[index]', '1')
    );
    await expect(second).toContainText('Not loaded yet');
    await expect.poll(() => coins.reads(), requestReady).toBeGreaterThan(0);
    await expectNothingSaidUnknown(page);

    await second.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(selector).toContainText('Account 2');
    await expect(row).toHaveCount(0);

    // The list reads the account Home shows, and says so.
    await selector.click();
    await expect(second).toContainText('Scanning addresses');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await coins.answer();
    await expect(row).toBeVisible(requestReady);
    await expectNothingSaidUnknown(page);
    await waitForOpenRequests(page, []);
  });
});

test.describe('When the coins could not be read', () => {
  test('the next page says why at once, while they are read again', async ({
    context,
    extensionId,
    homePage,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(180_000);
    const why = '503 Service Unavailable';
    const coins = await serveCoins(context);
    coins.fail();

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.setViewportSize({ width: 390, height: 760 });
    const total = SharedComponentsSelectors.AccountCardBalanceText;
    await expect(page.getByTestId(`${total}-reason`)).toContainText(why, requestReady);
    await expect(page.getByTestId(`${total}-unknown`)).toHaveText('Balance unknown');

    coins.hold();
    await homePage.goToSendFromTransfer();
    const choice = page.getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage);
    await expect(choice.getByTestId('btc-row-balance-unknown')).toHaveText('Balance unknown');
    await expect(choice.getByTestId('btc-row-balance-retry')).toHaveText('Try again');
    await expect.poll(() => coins.reads(), requestReady).toBeGreaterThan(0);
    await expect(choice.getByTestId('btc-row-balance-reason')).toContainText(why);

    await coins.answer();
    await expect(choice.getByTestId(CoreAssetSelectors.BtcAsset)).toContainText(
      '100 000 sats',
      requestReady
    );
    await expect(choice.getByTestId('btc-row-balance-reason')).toHaveCount(0);
    await waitForOpenRequests(page, []);
  });

  test('the send form says why at once when it is opened again', async ({
    context,
    extensionId,
    homePage,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(180_000);
    const why = '503 Service Unavailable';
    const coins = await serveCoins(context);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.setViewportSize({ width: 390, height: 760 });
    await expect(
      page.getByTestId(HomePageSelectors.AssetList).getByTestId(CoreAssetSelectors.BtcAsset)
    ).toContainText('100 000 sats', requestReady);
    await waitForOpenRequests(page, []);

    coins.fail();
    await homePage.goToSendFromTransfer();
    const bitcoin = page
      .getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage)
      .getByTestId(CoreAssetSelectors.BtcAsset);
    await bitcoin.click();
    const notice = page.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown);
    const reason = page.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownReason);
    await expect(notice).toContainText('Coins unknown', requestReady);
    await expect(reason).toContainText(why);

    await page.goBack();
    await expect(bitcoin).toBeVisible();
    coins.hold();
    await bitcoin.click();
    await expect(notice).toContainText('Coins unknown');
    await expect.poll(() => coins.reads(), requestReady).toBeGreaterThan(0);
    await expect(reason).toContainText(why);

    await coins.answer();
    await expect(page.getByTestId(SendCryptoAssetSelectors.SendForm)).toBeVisible(requestReady);
    await expect(notice).toHaveCount(0);
    await waitForOpenRequests(page, []);
  });

  test('the page of bitcoin says why, and reads them again with one press', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(180_000);
    const coins = await serveCoins(context);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    const row = page
      .getByTestId(HomePageSelectors.AssetList)
      .getByTestId(CoreAssetSelectors.BtcAsset);
    await expect(row).toContainText('100 000 sats', requestReady);
    await waitForOpenRequests(page, []);

    coins.fail();
    await row.click();
    const notRead = page.getByTestId(TokenDetailsSelectors.TokenDetailsError);
    await expect(notRead).toBeVisible(requestReady);
    fs.mkdirSync(dir, { recursive: true });
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 760 });
      await expect(notRead).toBeVisible();
      const file = path.join(dir, `bitcoin-page-not-read-${width}.png`);
      await page.screenshot({ path: file, animations: 'disabled' });
    }

    await expect(notRead).toContainText('Balance unknown');
    await expect(notRead).toContainText('503 Service Unavailable');
    await expect(notRead).not.toContainText('Lost in the stack');
    await expect(notRead.getByRole('button', { name: 'Go back' })).toBeVisible();

    await coins.answer();
    await notRead.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId(TokenDetailsSelectors.TokenOverviewAmount)).toHaveText(
      '100 000 sats',
      requestReady
    );
    await expect(notRead).toHaveCount(0);
    await waitForOpenRequests(page, []);
  });
});
