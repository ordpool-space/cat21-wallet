import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';
import { measureAmounts } from '@tests/fixtures/amounts-in-card';
import { closeOnceAnswered, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { confirmSignature, tickEveryAsset } from '@tests/fixtures/confirm-signature';
import { requestReady } from '@tests/fixtures/request-ready';
import { openTestSite } from '@tests/fixtures/test-site';
import { TEST_ACCOUNT_1_TAPROOT_ADDRESS } from '@tests/mocks/constants';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  catCoin,
  coinAt,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import fs from 'node:fs';
import path from 'node:path';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/**
 * Pictures of the page after a signPsbt request was sent, of the review of a send and of the page
 * after it, at 360 and 390 px. Each state checks its amounts first, so that a picture shows what
 * its name says, and measures that every amount is in one piece inside its card.
 */

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';
const widths = [390, 360];
const long = 123_456_789_012;

const stranger = HDKey.fromMasterSeed(new Uint8Array(32).fill(7));
if (!stranger.publicKey || !stranger.privateKey) throw new Error('The test key is not complete');
const strangerKey = stranger.privateKey;
const strangerAddress = btc.p2wpkh(stranger.publicKey).address;
if (!strangerAddress) throw new Error('The script has no address');

type Coin = ReturnType<typeof coinAt>;
interface RequestState {
  name: string;
  coins: Coin[];
  outputs: [to: string, sats: number][];
  /** The rows of the page, each label with its amount. */
  rows: string[];
  /** The large amount at the top, or none. */
  top?: string;
  hasNoPrice?: boolean;
  hasTick?: boolean;
}

/** A payment, change to the ordinals address, and a fee: every coin is of this wallet. */
function payment(sent: number, kept: number, fee: number): Pick<RequestState, 'coins' | 'outputs'> {
  return {
    coins: [coinAt(PAYMENT_ADDRESS, 'a1', sent + kept + fee)],
    outputs: [
      [RECIPIENT, sent],
      [TEST_ACCOUNT_1_TAPROOT_ADDRESS, kept],
    ],
  };
}
const requests: RequestState[] = [
  {
    name: 'all-own',
    ...payment(5_000, 250_000, 500),
    top: '5 000 sats',
    rows: ['Total spend5 500 sats ($3.26)', 'Sending5 000 sats ($2.96)', 'Fee500 sats ($0.30)'],
  },
  {
    name: 'millions',
    ...payment(8_400_000, 45_000_000, 1_200),
    top: '8 400 000 sats',
    rows: [
      'Total spend8 401 200 sats ($4,979.64)',
      'Sending8 400 000 sats ($4,978.93)',
      'Fee1 200 sats ($0.71)',
    ],
  },
  {
    name: 'twelve-digits',
    ...payment(long, 250_000, 1_000),
    top: '123 456 789 012 sats',
    rows: [
      'Total spend123 456 790 012 sats ($73,176,543.14)',
      'Sending123 456 789 012 sats ($73,176,542.55)',
      'Fee1 000 sats ($0.59)',
    ],
  },
  {
    name: 'without-a-price',
    ...payment(5_000, 250_000, 500),
    hasNoPrice: true,
    top: '5 000 sats',
    rows: ['Total spend5 500 sats', 'Sending5 000 sats', 'Fee500 sats'],
  },
  {
    // Buys the coin of the stranger for 50 000 sats.
    name: 'more-goes-out',
    coins: [coinAt(PAYMENT_ADDRESS, 'a1', 60_000), coinAt(strangerAddress, 'a2', 546)],
    outputs: [
      [TEST_ACCOUNT_1_TAPROOT_ADDRESS, 546],
      [RECIPIENT, 50_000],
      [PAYMENT_ADDRESS, 9_500],
    ],
    top: '49 954 sats',
    rows: ['Total spend49 954 sats ($29.61)'],
  },
  {
    name: 'sale',
    coins: [catCoin('a1', TEST_ACCOUNT_1_TAPROOT_ADDRESS), coinAt(strangerAddress, 'a2', 60_000)],
    outputs: [
      [strangerAddress, 546],
      [PAYMENT_ADDRESS, 50_000],
      [strangerAddress, 9_500],
    ],
    hasTick: true,
    rows: [],
  },
];
const sends = [
  { name: 'everyday', sats: 5_000, text: '5 000 sats ($2.96)' },
  { name: 'millions', sats: 8_400_000, text: '8 400 000 sats ($4,978.93)' },
  { name: 'twelve-digits', sats: long, text: '123 456 789 012 sats ($73,176,542.55)' },
];

function scriptOf(address: string) {
  return btc.OutScript.encode(btc.Address().decode(address));
}

async function withoutPrice(context: BrowserContext) {
  await context.route('**/api.ordpool.space/api/v1/prices', route =>
    route.fulfill({ status: 503, body: '' })
  );
}

/** The window reads where the cat is on its coin. */
async function mockCat(context: BrowserContext, { txid, vout, address, height, value }: Coin) {
  await context.route(
    url => url.hostname === 'ord.cat21.space' && /^\/(cat|inscription)\//u.test(url.pathname),
    route =>
      route.fulfill({
        json: {
          id: `${txid}i0`,
          number: 42,
          satpoint: `${txid}:${vout}:0`,
          address,
          content_type: null,
          height,
          fee: 1_000,
          weight: 500,
          value,
          block_hash: 'ab'.repeat(32),
          timestamp: 1_720_000_000,
        },
      })
  );
}

async function openRequest(context: BrowserContext, site: Page, { coins, outputs }: RequestState) {
  const tx = new btc.Transaction();
  for (const { address, txid, value, vout } of coins) {
    const witnessUtxo = { script: scriptOf(address), amount: BigInt(value) };
    tx.addInput({ txid: hexToBytes(txid), index: vout, witnessUtxo });
  }
  for (const [to, sats] of outputs) tx.addOutputAddress(to, BigInt(sats));
  coins.forEach(({ address }, index) => {
    if (address === strangerAddress) tx.signIdx(strangerKey, index);
  });
  const request = JSON.stringify({
    hex: bytesToHex(tx.toPSBT()),
    network: 'mainnet',
    broadcast: true,
  });
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.LeatherProvider.request('signPsbt', ${request}).catch(error => error)`
  );
  const popup = await popupOpens;
  await popup.evaluate(() => {
    window.close = () => undefined;
  });
  return { answer, popup };
}

/** The page at each width, and its amounts against their cards. */
async function capture(page: Page, name: string) {
  fs.mkdirSync(dir, { recursive: true });
  await page.addStyleTag({ content: '* { opacity: 1 !important }' });
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: path.join(dir, `sent-page-${name}-${width}.png`),
      animations: 'disabled',
    });
    // Soft, so that an amount that is too wide still leaves every picture.
    const { tooWide } = await measureAmounts(page.locator('body'));
    expect.soft(tooWide, `${name} at ${width} px`).toEqual([]);
  }
}

async function textOf(page: Page) {
  return ((await page.locator('body').innerText()) ?? '').replace(/[^\S\n]/gu, ' ');
}

// Signing in and the scan of the coins each take a while.
test.setTimeout(240_000);

for (const state of requests) {
  test(`picture: request ${state.name}`, async ({ context, extensionId, onboardingPage, page }) => {
    const sent = await mockPlainSendAccount(context, state.coins);
    for (const coin of state.coins) if (coin.hasCat) await mockCat(context, coin);
    if (state.hasNoPrice) await withoutPrice(context);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await connectSite(context);
    await waitForOpenRequests(page, []);
    await openTestSite(page);

    const { answer, popup } = await openRequest(context, page, state);
    if (state.hasTick) await tickEveryAsset(popup);
    await confirmSignature(popup);
    await expect(popup.getByRole('button', { name: 'Copy ID' })).toBeVisible(requestReady);
    expect(sent).toHaveLength(1);
    await capture(popup, `request-${state.name}`);

    const joined = (await textOf(popup)).replaceAll('\n', '');
    for (const row of state.rows) expect.soft(joined).toContain(row);
    const labels = ['Total spend', 'Sending', 'Fee'].filter(label => joined.includes(label));
    expect.soft(labels).toHaveLength(state.rows.length);
    if (state.top) expect.soft(await textOf(popup)).toContain(`${state.top}\n`);
    else expect.soft(joined).not.toContain('sats');
    expect.soft(joined.includes('$')).toBe(state.rows.length > 0 && !state.hasNoPrice);
    expect(await answer).toHaveProperty('result');
    await closeOnceAnswered(popup);
  });
}

for (const { name, sats, text } of sends) {
  test(`picture: send ${name}`, async ({
    context,
    extensionId,
    homePage,
    onboardingPage,
    page,
    sendPage,
  }) => {
    const sent = await mockPlainSendAccount(context, [paymentCoin('a1', sats + 1_000_000)]);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await homePage.sendButton.click();
    await sendPage.selectBtcAndGoToSendForm();
    await sendPage.waitForSendPageReady();
    await expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
    await sendPage.recipientInput.fill(RECIPIENT);
    await sendPage.amountInput.fill((sats / 1e8).toFixed(8));
    await sendPage.previewSendTxButton.click();
    await sendPage.feesListItem.filter({ hasText: 'High' }).click();
    await expect(sendPage.confirmationDetails).toBeVisible();
    await expect(sendPage.confirmationDetails).toContainText(text);
    await capture(page, `send-${name}-review`);

    await sendPage.clickInfoCardButton();
    await expect(page.getByRole('button', { name: 'Copy ID' })).toBeVisible();
    expect(sent).toHaveLength(1);
    await expect(page.locator('body')).toContainText(text);
    await capture(page, `send-${name}-sent`);
  });
}
