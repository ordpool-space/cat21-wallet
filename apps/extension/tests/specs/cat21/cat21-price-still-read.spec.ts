import { type BrowserContext, type Page, type Route, expect } from '@playwright/test';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { asAnsweredNow } from '@tests/mocks/price-of-now';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';
const widths = [360, 390];
const windowHeight = 1400;

// Real answers of https://api.ordpool.space, captured 2026-12-08 with curl:
// /api/v1/prices at 21:24:48Z, and
// /api/v1/historical-price?currency=USD&timestamp=1796677204 (24 hours before
// that answer's `time`) at 21:41:30Z. Both are served as if answered now.
const capturedAt = 1_796_763_604;
const capturedPrices =
  '{"time":1796763604,"USD":47461,"EUR":43687,"GBP":36580,"CAD":67725,"CHF":40648,"AUD":72213,"JPY":7653802}';
const capturedHistoricalPrice =
  '{"prices":[{"time":1796677200,"USD":47714}],"exchangeRates":{"USDEUR":0.92,"USDGBP":0.77,"USDCAD":1.43,"USDCHF":0.86,"USDAUD":1.52,"USDJPY":161.27}}';

/** The account holds one coin, which came in with the only transaction of its history. */
async function serveAccount(context: BrowserContext) {
  const coin = paymentCoin('a1', 100_000);
  await mockPlainSendAccount(context, [coin]);
  const received = {
    txid: coin.txid,
    // Half an hour more, so that the age stays the same for the whole test.
    status: {
      confirmed: true,
      block_height: coin.height,
      block_time: Math.floor(Date.now() / 1000) - 2 * 3600 - 1800,
    },
    vin: [
      {
        txid: 'ab'.repeat(32),
        vout: 0,
        prevout: { scriptpubkey_address: RECIPIENT, value: 101_000 },
      },
    ],
    vout: [{ scriptpubkey_address: PAYMENT_ADDRESS, value: coin.value }],
  };
  await context.route(`**/api/address/${PAYMENT_ADDRESS}/txs`, route =>
    route.fulfill({ json: [received] })
  );
}

/**
 * The price service takes its time: a read of the price has no answer until `answer`. No request
 * of the wallet gives up before, so the first read does not end by itself on a slow machine.
 */
async function holdPrice(context: BrowserContext) {
  await context.addInitScript(() => {
    AbortSignal.timeout = () => new AbortController().signal;
  });
  const held: Route[] = [];
  let isAnswered = false;
  function fulfill(route: Route) {
    return route.fulfill({
      contentType: 'application/json',
      body: asAnsweredNow(capturedPrices, capturedAt),
    });
  }
  await context.route('**/api/v1/prices', async route => {
    if (isAnswered) await fulfill(route);
    else held.push(route);
  });
  await context.route('**/api/v1/historical-price**', route =>
    route.fulfill({
      contentType: 'application/json',
      body: asAnsweredNow(capturedHistoricalPrice, capturedAt),
    })
  );
  return {
    reads: () => held.length,
    async answer() {
      isAnswered = true;
      await Promise.all(held.map(fulfill));
    },
  };
}

const homeBalances = [
  [
    SharedComponentsSelectors.AccountCardBalanceText,
    SharedComponentsSelectors.AccountCardBalanceDollars,
  ],
  [HomePageSelectors.AvailableBalance, HomePageSelectors.AvailableBalanceDollars],
] as const;

/** Where the amounts in bitcoin stand on Home. */
function placesOnHome(page: Page) {
  const row = page
    .getByTestId(HomePageSelectors.AssetList)
    .getByTestId(CoreAssetSelectors.BtcAsset);
  const places = [...homeBalances.map(([id]) => page.getByTestId(id)), row];
  return Promise.all(places.map(place => place.boundingBox()));
}

/** Total and available balance, and the row of bitcoin: its name, its unit and its amounts. */
async function expectHome(page: Page, amount: string, dollars: string, row: string) {
  for (const [amountId, dollarsId] of homeBalances) {
    await expect(page.getByTestId(amountId)).toHaveText(amount, requestReady);
    await expect(page.getByTestId(dollarsId)).toHaveText(dollars, requestReady);
  }
  await expect(
    page.getByTestId(HomePageSelectors.AssetList).getByTestId(CoreAssetSelectors.BtcAsset)
  ).toHaveText(row);
}

/** The only row of the history on the page of bitcoin. */
async function expectPayment(page: Page, text: string) {
  await expect(page.getByRole('button').filter({ hasText: /^Received/u })).toHaveText(
    text,
    requestReady
  );
}

/** Pictures at every width of what `check` finds, which stands there before and after each. */
async function shoot(page: Page, name: string, check: () => Promise<void>) {
  fs.mkdirSync(dir, { recursive: true });
  for (const width of widths) {
    await page.setViewportSize({ width, height: windowHeight });
    await check();
    const file = path.join(dir, `${name}-${width}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    await check();
  }
}

test.describe('While the bitcoin price is still read', () => {
  test('the balances and the history are there in bitcoin, and get their dollars with the price', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(180_000);
    await serveAccount(context);
    const price = await holdPrice(context);
    let coinReads = 0;
    page.on('response', response => {
      if (response.url().endsWith(`/api/address/${PAYMENT_ADDRESS}/utxo`)) coinReads += 1;
    });

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await expect.poll(() => coinReads, requestReady).toBeGreaterThan(0);
    await expect.poll(() => price.reads(), requestReady).toBeGreaterThan(0);

    await shoot(page, 'price-still-read-home', async () => {
      await expectHome(page, '100 000 sats', '', 'BitcoinBTC100 000 sats');
      await expect(page.getByText('$')).toHaveCount(0);
    });
    const placesBefore = await placesOnHome(page);
    expect(placesBefore).not.toContain(null);

    await page
      .getByTestId(HomePageSelectors.AssetList)
      .getByTestId(CoreAssetSelectors.BtcAsset)
      .click();
    const overview = page.getByTestId(TokenDetailsSelectors.TokenOverviewAmount);
    const dollars = page.getByTestId(TokenDetailsSelectors.TokenOverviewFiatAmount);
    const priceRow = page.getByTestId(TokenDetailsSelectors.TokenDetailsPrice);
    await shoot(page, 'price-still-read-bitcoin', async () => {
      await expect(overview).toHaveText('100 000 sats', requestReady);
      await expectPayment(page, 'Received2h ago+ 100 000 sats');
      await expect(priceRow).toHaveCount(0);
      await expect(page.getByText('$')).toHaveCount(0);
    });

    await price.answer();
    await shoot(page, 'price-read-bitcoin', async () => {
      await expect(dollars).toHaveText('$47.46', requestReady);
      await expect(overview).toHaveText('100 000 sats');
      await expectPayment(page, 'Received2h ago+ 100 000 sats$47.46');
      await expect(priceRow).toHaveText('Price$47,461.00');
    });

    await page.goBack();
    await shoot(page, 'price-read-home', () =>
      expectHome(page, '100 000 sats', '$47.46', 'BitcoinBTC100 000 sats $47.46')
    );
    // The dollars came to their own line, and no amount moved.
    expect(await placesOnHome(page)).toEqual(placesBefore);
    await waitForOpenRequests(page, []);
  });
});
