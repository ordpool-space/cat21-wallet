import { type BrowserContext, type Page, type Route, expect } from '@playwright/test';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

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
 * `answer`. No request of the wallet gives up before, so a read does not fail by itself.
 */
async function serveCoins(context: BrowserContext) {
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await context.addInitScript(() => {
    AbortSignal.timeout = () => new AbortController().signal;
  });
  const held: Route[] = [];
  let isHeld = false;
  await context.route('**/api/address/**', async route => {
    if (isHeld) held.push(route);
    else await route.fallback();
  });
  return {
    hold: () => void (isHeld = true),
    reads: () => held.length,
    async answer() {
      isHeld = false;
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
    await expect(row).toContainText('0.001', requestReady);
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
    await expect(overview).toHaveText('0.001 BTC', requestReady);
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
    await expect(overview).toHaveText('0.001 BTC', requestReady);
    await expectNothingSaidUnknown(page);
    await waitForOpenRequests(page, []);
  });
});
