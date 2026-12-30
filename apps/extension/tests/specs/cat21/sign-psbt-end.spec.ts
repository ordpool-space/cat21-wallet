import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { closeOnceAnswered, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { confirmWithAssetTick } from '@tests/fixtures/confirm-signature';
import { requestReady } from '@tests/fixtures/request-ready';
import { openTestSite } from '@tests/fixtures/test-site';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockOrdOutputs,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/**
 * Confirm of a signPsbt request waits until the end of the request was in the
 * window, for a coin that carries an inscription and comes back to the account
 * as it is, so that no box asks for a tick; and with a box where it leaves.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');
const toScroll = 'Scroll down to see the whole request.';
const checkingCoins = 'Checking your coins.';
const small = { width: 390, height: 600 };
const coin = paymentCoin('a1', 100_000, true);
const funds = paymentCoin('a2', 30_000);

// Signing in and the coin scan each take a while on a busy machine.
test.setTimeout(120_000);

test.beforeEach(async ({ context, extensionId, onboardingPage, page }) => {
  await mockPlainSendAccount(context, [coin, funds]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await connectSite(context);
  await waitForOpenRequests(page, []);
  await openTestSite(page);
});

/** Holds what the coin carries until `release`, so that a window has its size first. */
async function holdContents(context: BrowserContext) {
  const held = Promise.withResolvers<void>();
  await context.route(
    url => url.hostname === 'ord.ordpool.space' && url.pathname.startsWith('/output/'),
    async route => {
      await held.promise;
      await route.fallback();
    }
  );
  return () => held.resolve();
}

/** The window of the request does not close itself: the test does, once its reads are answered. */
async function openRequest(
  context: BrowserContext,
  site: Page,
  size: typeof small,
  inscribedTo = PAYMENT_ADDRESS
) {
  const tx = new btc.Transaction();
  const script = btc.OutScript.encode(btc.Address().decode(PAYMENT_ADDRESS));
  for (const { txid, value, vout } of [coin, funds]) {
    const witnessUtxo = { script, amount: BigInt(value) };
    tx.addInput({ txid: hexToBytes(txid), index: vout, witnessUtxo });
  }
  tx.addOutputAddress(inscribedTo, BigInt(coin.value));
  tx.addOutputAddress(RECIPIENT, 29_500n);
  const request = JSON.stringify({ hex: bytesToHex(tx.toPSBT()), network: 'mainnet' });
  const release = await holdContents(context);
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.LeatherProvider.request('signPsbt', ${request}).catch(error => error)`
  );
  const popup = await popupOpens;
  await popup.evaluate(() => {
    window.close = () => undefined;
  });
  await popup.setViewportSize(size);
  const confirm = popup.getByTestId('sign-psbt-confirm-button');
  const cancel = popup.getByTestId('sign-psbt-deny-button');
  const waitsFor = popup.getByTestId(SendCryptoAssetSelectors.PsbtToRead);
  const region = popup.getByRole('region', { name: 'Transaction' });
  const end = popup.getByText('Please review the recipient address');
  await expect(waitsFor).toHaveText(checkingCoins, requestReady);
  await expect(confirm).toBeDisabled();
  await expect(cancel).toBeEnabled();
  return { answer, cancel, confirm, end, popup, region, release, waitsFor };
}
type OpenRequest = Awaited<ReturnType<typeof openRequest>>;

/** Turns the wheel over the request until it moves no further. */
async function turnWheelToEnd({ popup, region }: OpenRequest) {
  await region.hover();
  await expect(async () => {
    const before = await region.evaluate(part => part.scrollTop);
    await popup.mouse.wheel(0, 200);
    await popup.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    expect(before).toBeGreaterThan(0);
    expect(await region.evaluate(part => part.scrollTop)).toBe(before);
  }).toPass({ timeout: 15_000 });
}

/** The end of the request stands in full above the bar with the buttons. */
async function expectEndInView({ end, region }: OpenRequest) {
  const barTop = await region.evaluate(
    part => part.nextElementSibling?.getBoundingClientRect().top
  );
  const box = await end.boundingBox();
  if (barTop === undefined || !box) throw new Error('The window lacks the bar or the end');
  expect(box.y + box.height).toBeLessThanOrEqual(barTop);
}

test('Confirm waits for the end of the request, and says so', async ({ context, page }) => {
  const request = await openRequest(context, page, small);
  const { answer, cancel, confirm, end, popup, release, waitsFor } = request;
  const carried = popup.getByTestId(SendCryptoAssetSelectors.PsbtSignedInputAsset);
  release();
  await expect(waitsFor).toHaveText(toScroll);
  await expect(carried).toHaveCount(1);
  await expect(carried).not.toBeInViewport();
  await expect(popup.getByTestId('cat21-asset-consent-checkbox')).toHaveCount(0);
  await expect(confirm).toBeDisabled();
  await expect(cancel).toBeEnabled();

  // The amounts and the inscription were seen now, and what follows them was not.
  await carried.scrollIntoViewIfNeeded();
  await expect(carried).toBeInViewport({ ratio: 1 });
  await expect(end).not.toBeInViewport();
  await popup.evaluate(
    () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
  await expect(waitsFor).toHaveText(toScroll);
  await expect(confirm).toBeDisabled();

  await turnWheelToEnd(request);
  await expect(confirm).toBeEnabled();
  await expect(waitsFor).toHaveCount(0);
  await expectEndInView(request);

  // What is opened afterwards makes the request longer, and it stays seen.
  await popup.getByText('See details').last().click();
  await expect(popup.getByText('See less')).toHaveCount(1);
  await expect(confirm).toBeEnabled();
  await confirm.click();
  expect(await answer).toHaveProperty('result.hex');
  await closeOnceAnswered(popup);
});

test('Confirm waits for the tick for an inscription that leaves', async ({ context, page }) => {
  const request = await openRequest(context, page, small, RECIPIENT);
  const { answer, confirm, popup, release, waitsFor } = request;
  release();
  await expect(waitsFor).toHaveText(toScroll);
  await turnWheelToEnd(request);
  await expect(waitsFor).toHaveText('Tick the box above before you confirm.');
  await expect(confirm).toBeDisabled();
  const warning = popup.getByTestId(SendCryptoAssetSelectors.PsbtCanChange);
  await expect(warning).toContainText('which is not an address of this wallet.');
  const address = warning.getByRole('button');
  await address.click();
  await expect(address).toHaveText(RECIPIENT);
  await confirmWithAssetTick(popup, /^I give away Inscription .+ and the .+ it sits on to \S+\.$/u);
  expect(await answer).toHaveProperty('result.hex');
  await closeOnceAnswered(popup);
});

test('five inscriptions that leave stand by name where the sentences count them', async ({
  context,
  page,
}) => {
  await mockOrdOutputs(context, [{ ...coin, inscriptionCount: 5 }]);
  const request = await openRequest(context, page, { width: 390, height: 1600 }, RECIPIENT);
  const { answer, popup, release } = request;
  release();
  const warning = popup.getByTestId(SendCryptoAssetSelectors.PsbtCanChange);
  await expect(warning).toContainText('and 2 more go to');
  const carried = popup.getByTestId(SendCryptoAssetSelectors.PsbtSignedInputAsset);
  await expect(carried).toHaveText(
    [0, 1, 2, 3, 4].map(n => new RegExp(`^Inscription .+i${n}$`, 'u'))
  );
  for (const name of await carried.all()) await expect(name).toBeVisible();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // The end of the window's entrance animations.
  await popup.addStyleTag({ content: '* { opacity: 1 !important }' });
  await popup.screenshot({
    path: path.join(OUT_DIR, 'sign-five-assets-390.png'),
    animations: 'disabled',
  });
  await confirmWithAssetTick(
    popup,
    /^I give away Inscription .+ and 2 more and the .+ they sit on to \S+\.$/u
  );
  expect(await answer).toHaveProperty('result.hex');
  await closeOnceAnswered(popup);
});

test('the keyboard alone reaches the end of the request', async ({ context, page }) => {
  const { answer, confirm, popup, region, release, waitsFor } = await openRequest(
    context,
    page,
    small
  );
  release();
  await expect(waitsFor).toHaveText(toScroll);
  await expect(async () => {
    await popup.keyboard.press('Tab');
    await expect(region).toBeFocused({ timeout: 100 });
  }).toPass({ timeout: 15_000 });
  await popup.keyboard.press('End');
  await expect(confirm).toBeEnabled();
  await expect(async () => {
    await popup.keyboard.press('Tab');
    await expect(confirm).toBeFocused({ timeout: 100 });
  }).toPass({ timeout: 15_000 });
  await popup.keyboard.press('Enter');
  expect(await answer).toHaveProperty('result.hex');
  await closeOnceAnswered(popup);
});

test('the end counts only once the coins are checked', async ({ context, page }) => {
  const request = await openRequest(context, page, small);
  const { answer, confirm, popup, release, waitsFor } = request;
  await turnWheelToEnd(request);
  await expect(waitsFor).toHaveText(checkingCoins);
  await expect(confirm).toBeDisabled();
  release();
  await turnWheelToEnd(request);
  await expect(confirm).toBeEnabled();
  await closeOnceAnswered(popup);
  expect(await answer).toHaveProperty('error');
});

test('a window that shows the whole request needs no scrolling', async ({ context, page }) => {
  const { answer, confirm, popup, release, waitsFor } = await openRequest(context, page, small);
  release();
  await expect(waitsFor).toHaveText(toScroll);
  await popup.setViewportSize({ width: 390, height: 1400 });
  await expect(confirm).toBeEnabled();
  await expect(waitsFor).toHaveCount(0);
  await popup.setViewportSize(small);
  await expect(confirm).toBeEnabled();
  await closeOnceAnswered(popup);
  expect(await answer).toHaveProperty('error');
});

// A page zoomed by the browser has a smaller window: the one a request opens in, 390 x 756.
for (const { name, fontSize, size } of [
  { name: 'text at 200 %', fontSize: '200%', size: small },
  { name: 'the page at 110 %', fontSize: '100%', size: { width: 354, height: 687 } },
  { name: 'the page at 200 %', fontSize: '100%', size: { width: 195, height: 378 } },
]) {
  test(`the end of the request can be reached with ${name}`, async ({ context, page }) => {
    const request = await openRequest(context, page, size);
    const { answer, confirm, popup, release, waitsFor } = request;
    await popup.addStyleTag({ content: `html { font-size: ${fontSize} }` });
    release();
    await expect(waitsFor).toHaveText(toScroll);
    await expect(confirm).toBeDisabled();
    await turnWheelToEnd(request);
    await expect(confirm).toBeEnabled();
    await expectEndInView(request);
    await closeOnceAnswered(popup);
    expect(await answer).toHaveProperty('error');
  });
}
