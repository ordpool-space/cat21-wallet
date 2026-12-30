import { type BrowserContext, type Locator, type Page, expect } from '@playwright/test';
import { passTime } from '@tests/fixtures/close-once-answered';
import { requestReady } from '@tests/fixtures/request-ready';
import { readChangedFee, readSendRequest, shownSats, textOf } from '@tests/fixtures/shown-send';
import { singlePresses } from '@tests/fixtures/single-presses';
import { expectInView } from '@tests/fixtures/window-sizes';
import {
  mockPlainSendAccount,
  openSendRequest,
  paidFee,
  paymentCoin,
  readTransaction,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

import { test } from '../../fixtures/fixtures';
import type { OnboardingPage } from '../../page-object-models/onboarding.page';

interface RequestFixtures {
  context: BrowserContext;
  page: Page;
  extensionId: string;
  onboardingPage: OnboardingPage;
}

/**
 * The fee of a site's `sendTransfer` request: a custom rate has the bounds of
 * the send form, and the transaction signed on "Approve" is the one whose fee
 * is on the screen. When the account's coins changed since, the first
 * "Approve" shows the new fee and signs nothing.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

// Signing in and the coin scan each take a while on a busy machine.
test.setTimeout(90_000);

async function capture(target: Page, name: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await target.setViewportSize({ width: 390, height: 640 });
  // The window's entrance animations do not run on the clock the spec moves; this is their end.
  await target.addStyleTag({ content: '* { opacity: 1 !important }' });
  await target.screenshot({ path: path.join(OUT_DIR, `${name}.png`), animations: 'disabled' });
}

/** Opens the request window of a `sendTransfer` of `amountSats` and waits for "Approve". */
async function openRequest(context: BrowserContext, page: Page, amountSats: number) {
  const request = await openSendRequest(context, page, amountSats);
  await request.popup.setViewportSize({ width: 390, height: 640 });
  await expect(request.approve).toBeVisible(requestReady);
  await request.seeToEnd();
  return request;
}

/** The fee beside "Approve", while it has to be approved again. */
function changedFee(popup: Page) {
  return popup.getByTestId(SendCryptoAssetSelectors.ChangedFee);
}

function feeRow(popup: Page) {
  return popup.getByRole('button').filter({ hasText: 'sats/vB' });
}

test('a custom rate up to 50 times the high rate is taken, above it the editor says so', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const coins = [paymentCoin('a1', 100_000)];
  const sent = await mockPlainSendAccount(context, coins);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const { popup, approve, answer, close, seeToEnd } = await openRequest(context, page, 20_000);

  await feeRow(popup).click();
  await popup.getByText('Custom', { exact: true }).click();
  // The high rate is 3.012 sat/vB, so the bound is 150.6.
  await popup.getByPlaceholder('0').fill('151');
  await popup.getByText('Save', { exact: true }).click();
  await expect(popup.getByText('Fee is too high')).toBeVisible();
  await expect(approve).toHaveCount(0);
  await capture(popup, 'site-request-rate-too-high');

  await popup.getByPlaceholder('0').fill('150');
  await expect(popup.getByText('Fee is too high')).toHaveCount(0);
  await popup.getByText('Save', { exact: true }).click();
  await expect(approve).toBeVisible();
  await seeToEnd();
  const { fee } = await readSendRequest(popup);
  expect(sent).toEqual([]);
  await approve.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(fee).toBe(shownSats(paidFee(sent[0], coins)));
  expect(await answer).toMatchObject({ result: { txid: readTransaction(sent[0]).txid } });
  await close();
});

test('a double click on "Save" in the fee editor approves nothing', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const sent = await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const { popup, approve, answer, close, seeToEnd } = await openRequest(context, page, 20_000);

  for (const option of ['Standard', 'Fast']) {
    await feeRow(popup).click();
    await popup.getByText(option, { exact: true }).click();
    const box = await popup.getByRole('button', { name: 'Save' }).boundingBox();
    if (!box) throw new Error('the button is not on the screen');
    const pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await popup.mouse.move(pointer.x, pointer.y);
    await popup.mouse.down({ clickCount: 1 });
    await popup.mouse.up({ clickCount: 1 });
    // The second click of the pair comes when "Approve" is there.
    await expect(approve).toBeVisible();
    await expect(approve).toBeDisabled();
    await popup.mouse.down({ clickCount: 2 });
    await popup.mouse.up({ clickCount: 2 });
    await expect(feeRow(popup)).toContainText(option);
    await seeToEnd();
    await expect(approve).toBeEnabled();
    expect(sent).toEqual([]);
    const isUnderPointer = await approve.evaluate(
      (button, { x, y }) => button.contains(document.elementFromPoint(x, y)),
      pointer
    );
    expect(isUnderPointer).toBe(true);
  }

  await approve.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(await answer).toMatchObject({ result: { txid: readTransaction(sent[0]).txid } });
  await close();
});

const coinsLine =
  'Your coins changed, so the fee was calculated again. Check it and approve again.';

const bothLine =
  'Your coins and the fee rates changed, so the fee was calculated again. Check it and approve again.';

/**
 * A request of 45 000 sats whose window shows a transaction over a coin that is
 * gone: another wallet with the same keys spent it, and the window read the
 * coins again when the person came back from the fee editor.
 */
async function openRequestWithSpentCoin({
  context,
  page,
  extensionId,
  onboardingPage,
}: RequestFixtures) {
  const large = paymentCoin('a1', 60_000);
  const small = [paymentCoin('b2', 30_000), paymentCoin('c3', 30_000)];
  const inscribed = paymentCoin('d4', 200_000, true);
  const all = [large, ...small, inscribed];
  const coins = [...all];
  const sent = await mockPlainSendAccount(context, coins);
  // The coin set is read again once it is older than ten seconds.
  await context.clock.install();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const request = await openRequest(context, page, 45_000);
  const { popup } = request;
  const firstFee = await textOf(feeRow(popup));

  await feeRow(popup).click();
  await expect(popup.getByText('Edit fee')).toBeVisible();
  coins.splice(coins.indexOf(large), 1);
  const coinsRead = popup.waitForResponse(response => /\/address\/.*\/utxo$/.test(response.url()));
  await passTime(popup, 11_000);
  await popup.getByText('Save', { exact: true }).click();
  await coinsRead;
  await expect(popup.getByText(shownSats(60_000).replaceAll(' ', '\u00a0')).first()).toBeVisible();
  await request.seeToEnd();
  return { ...request, sent, small, all, firstFee };
}

/** What the page of a request that ended without a transaction says, and what the site hears. */
interface EndWithoutTransaction {
  shown: string[];
  code: number;
  message: string;
}
async function expectNothingSent(
  { popup, answer }: Awaited<ReturnType<typeof openRequest>>,
  { shown, code, message }: EndWithoutTransaction
) {
  await expect(popup.getByText('Nothing was sent', { exact: true })).toBeVisible();
  for (const text of shown) await expect(popup.getByText(text, { exact: true })).toBeVisible();
  // The whole answer: neither a signature nor a transaction is in it.
  expect(await answer).toEqual({
    jsonrpc: '2.0',
    id: expect.any(String),
    error: { code, message },
  });
}

/** The words of a text that go over the end of a line. */
function brokenWords(text: Locator) {
  return text.evaluate(element => {
    const node = element.firstChild;
    if (!node) throw new Error('There is no text');
    return [...(node.textContent ?? '').matchAll(/\S+/gu)].flatMap(({ 0: word, index }) => {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + word.length);
      return new Set([...range.getClientRects()].map(({ top }) => top)).size > 1 ? [word] : [];
    });
  });
}

const notChecked = {
  shown: [
    'The transaction was not signed.',
    'The coins in this request could not be checked just now, so nothing was signed. Start the request again from the site.',
  ],
  code: -32600,
  message: 'The wallet returned no signature for this request.',
};

test('a coin whose transaction cannot be read after the approval: nothing is sent, and the window says why', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const sent = await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await context.route('**/api/tx/*', route => route.fulfill({ status: 503, body: 'error' }));
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const request = await openRequest(context, page, 20_000);

  await request.approve.click();
  await expectNothingSent(request, notChecked);
  expect(await brokenWords(request.popup.getByText(notChecked.shown[1]))).toEqual([]);
  expect(sent).toEqual([]);
  await capture(request.popup, 'site-request-coin-not-read');
});

test('a coin whose txid does not fit the transaction the server gives: nothing is sent, and the window says why', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const coin = { ...paymentCoin('a1', 100_000), txid: 'a1'.repeat(32) };
  const sent = await mockPlainSendAccount(context, [coin]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const request = await openRequest(context, page, 20_000);

  const read = context.waitForEvent('response', r => r.url().endsWith(`/api/tx/${coin.txid}`));
  await request.approve.click();
  expect((await read).status()).toBe(200);
  await expectNothingSent(request, notChecked);
  expect(sent).toEqual([]);
});

test('a signed transaction that cannot be noted: nothing is sent, and the window does not say it was not signed', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const sent = await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const request = await openRequest(context, page, 20_000);
  // The note a signed transaction leaves in the session storage is not taken.
  await request.popup.evaluate(() => {
    const { session } = chrome.storage;
    const set = session.set.bind(session);
    session.set = (items: Record<string, unknown>) =>
      JSON.stringify(items).includes('"stage":"signed"')
        ? Promise.reject(new Error('Session storage is full'))
        : set(items);
  });

  await request.approve.click();
  await expectNothingSent(request, {
    shown: ['Session storage is full'],
    code: 4002,
    message: 'The transaction was not sent.',
  });
  await expect(request.popup.getByText('not signed')).toHaveCount(0);
  await expect(request.popup.getByText('broadcast')).toHaveCount(0);
  expect(sent).toEqual([]);
  await capture(request.popup, 'site-request-signed-not-sent');
});

test('coins that changed while the window was open show their fee before anything is signed', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const { popup, approve, answer, close, sent, small, all, firstFee, seeToEnd } =
    await openRequestWithSpentCoin({ context, page, extensionId, onboardingPage });

  await approve.click();
  await expect(feeRow(popup)).not.toHaveText(firstFee);
  await expect(popup.getByRole('alert')).toHaveText(coinsLine);
  expect(sent).toEqual([]);
  await expectInView(changedFee(popup), popup.getByRole('alert'), approve);
  await capture(popup, 'site-request-coins-changed');
  await seeToEnd();

  const { fee } = await readSendRequest(popup);
  expect(await readChangedFee(popup)).toEqual({ fee, chosenRate: 'Chosen rate: 1.81 sat/vB' });
  await approve.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(readTransaction(sent[0]).inputs.sort()).toEqual(small.map(c => `${c.txid}:${c.vout}`));
  expect(fee).toBe(shownSats(paidFee(sent[0], all)));
  expect(await answer).toMatchObject({ result: { txid: readTransaction(sent[0]).txid } });
  await close();
});

test('coins and rates that both changed show their fee beside the button', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const { popup, approve, answer, close, sent, all, seeToEnd } = await openRequestWithSpentCoin({
    context,
    page,
    extensionId,
    onboardingPage,
  });
  await context.route('**/v1/fees/precise', route =>
    route.fulfill({
      json: { ...preciseFeesFixture(), fastestFee: 20, halfHourFee: 12, hourFee: 5 },
    })
  );
  const answered = popup.waitForResponse('**/v1/fees/precise');
  await passTime(popup, '02:15');
  await answered;

  await approve.click();
  await expect(popup.getByRole('alert')).toHaveText(bothLine);
  await expectInView(changedFee(popup), popup.getByRole('alert'), approve);
  await capture(popup, 'site-request-both-changed');
  await seeToEnd();
  expect(sent).toEqual([]);

  const { fee } = await readSendRequest(popup);
  expect(await readChangedFee(popup)).toEqual({ fee, chosenRate: 'Chosen rate: 12 sat/vB' });
  await approve.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(fee).toBe(shownSats(paidFee(sent[0], all)));
  expect(await answer).toMatchObject({ result: { txid: readTransaction(sent[0]).txid } });
  await close();
});

for (const { name, press } of singlePresses) {
  test(`${name} sends nothing when the fee changed, a new press does`, async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { popup, approve, answer, close, sent, seeToEnd } = await openRequestWithSpentCoin({
      context,
      page,
      extensionId,
      onboardingPage,
    });
    await press({ button: approve, changedLine: coinsLine, seeToEnd });
    await expect(popup.getByRole('alert')).toHaveText(coinsLine);
    await seeToEnd();
    await expect(approve).toBeEnabled();
    expect(sent).toEqual([]);

    await approve.press('Enter');
    await expect.poll(() => sent.length).toBe(1);
    expect(await answer).toMatchObject({ result: { txid: readTransaction(sent[0]).txid } });
    await close();
  });
}

test('fee rates that move all the time do not stop the first approval, for ten minutes', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const coins = [paymentCoin('a1', 100_000)];
  const sent = await mockPlainSendAccount(context, coins);
  let answers = 0;
  await context.route('**/v1/fees/precise', async route => {
    const moved = ++answers * 0.01;
    const rates = {
      ...preciseFeesFixture(),
      halfHourFee: 1.812 + moved,
      fastestFee: 3.012 + moved,
    };
    await route.fulfill({ json: rates });
  });
  await context.clock.install();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const { popup, approve, answer, close } = await openRequest(context, page, 20_000);
  const shownFee = await textOf(feeRow(popup));
  const { fee } = await readSendRequest(popup);

  // An open window asks every two minutes.
  for (let i = 0; i < 4; i++) {
    const answered = popup.waitForResponse('**/v1/fees/precise');
    await passTime(popup, '02:15');
    await answered;
  }
  expect(await textOf(feeRow(popup))).toBe(shownFee);
  await approve.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(fee).toBe(shownSats(paidFee(sent[0], coins)));
  expect(await answer).toMatchObject({ result: { txid: readTransaction(sent[0]).txid } });
  await close();
});

test('a coin that arrives while the window is open pays only after its own scan', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  const first = paymentCoin('a1', 60_000);
  const clean = paymentCoin('b2', 70_000);
  const inscribed = paymentCoin('c3', 500_000, true);
  const coins = [first];
  const sent = await mockPlainSendAccount(context, coins);
  await context.clock.install();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const { popup, approve, answer, close, seeToEnd } = await openRequest(context, page, 45_000);

  await feeRow(popup).click();
  await expect(popup.getByText('Edit fee')).toBeVisible();
  coins.splice(0, 1, clean, inscribed);
  await passTime(popup, 11_000);
  await popup.getByText('Save', { exact: true }).click();
  await expect(popup.getByText(shownSats(70_000).replaceAll(' ', '\u00a0')).first()).toBeVisible();
  await expect(approve).toBeVisible();

  // The window holds the transaction over the coin before, until the approval calculates it again.
  await seeToEnd();
  await approve.click();
  await expect(popup.getByRole('alert')).toHaveText(coinsLine);
  expect(sent).toEqual([]);

  // The inscription coin is the largest one, so a selection over every coin takes it.
  const { fee } = await readSendRequest(popup);
  await seeToEnd();
  await approve.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(readTransaction(sent[0]).inputs).toEqual([`${clean.txid}:${clean.vout}`]);
  expect(fee).toBe(shownSats(paidFee(sent[0], [clean, inscribed])));
  expect(await answer).toMatchObject({ result: { txid: readTransaction(sent[0]).txid } });
  await close();
});
