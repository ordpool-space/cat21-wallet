import { type Route, expect } from '@playwright/test';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  paymentCoin,
  readOnlyPosted,
} from '@tests/mocks/mock-plain-send-account';

import { test } from '../../fixtures/fixtures';

test.setTimeout(90_000);

/**
 * The cat forms of the built wallet: what a person typed is what the next page
 * shows and what the wallet stores or signs.
 */

test('the limits page belongs to one account', async ({
  context,
  extensionId,
  globalPage,
  homePage,
  onboardingPage,
  page,
}) => {
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithTestAccount(extensionId);
  const limitsUrl = `chrome-extension://${extensionId}/index.html#/cat21-agent-policy`;

  const limits = await context.newPage();
  await limits.goto(limitsUrl);
  const account = limits.getByTestId('cat21-agent-policy-account');
  const perAction = limits.locator('[name="maxSpendPerActionSats"]');
  await expect(account).toBeVisible();
  const firstAccount = await account.innerText();
  const proposed = await perAction.inputValue();
  await perAction.fill('4321');

  // Another window of the wallet switches the account while the page is open.
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await homePage.switchAccount(1);
  await expect(account).not.toHaveText(firstAccount);
  await expect(perAction).toHaveValue(proposed);
  await perAction.fill('1234');
  await limits.getByTestId('cat21-agent-policy-save').click();
  await expect(limits.getByTestId('cat21-agent-policy-form')).toHaveCount(0);

  await limits.goto('about:blank');
  await limits.goto(limitsUrl);
  await expect(perAction).toHaveValue('1234');
  await homePage.switchAccount(0);
  await expect(account).toHaveText(firstAccount);
  await expect(perAction).toHaveValue(proposed);
});

test('a review shows what the fields hold', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  const lookups: Route[] = [];
  await context.route('https://ord.cat21.space/cat/42', route => void lookups.push(route));
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);

  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-transfer`);
  const cat = page.locator('[name="catNumber"]');
  const recipient = page.locator('[name="recipient"]');
  const review = page.getByTestId('cat21-transfer-form-submit');
  await cat.fill('42');
  await recipient.fill(RECIPIENT);
  await review.click();
  await expect.poll(() => lookups.length).toBe(1);
  for (const part of [cat, recipient, page.locator('[name="feeRate"]'), review]) {
    await expect(part).toBeDisabled();
  }

  await lookups[0].fulfill({ status: 404, body: 'cat 42 not found' });
  await expect(page.getByText('No cat with the number 42')).toBeVisible();
  for (const part of [cat, recipient, review]) await expect(part).toBeEnabled();
  await expect(recipient).toHaveValue(RECIPIENT);
});

test('a typed tip reaches the signature window and the transaction', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  const sent = await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);

  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
  const minted = await page.locator('[name="recipient"]').inputValue();
  await page.locator('[name="tipAddress"]').fill(RECIPIENT);
  const tip = page.locator('[name="tipValueSats"]');
  // Key by key, the way a person fills the field.
  await tip.pressSequentially('12.5');
  await page.getByTestId('cat21-mint-form-submit').click();
  await expect(page.getByTestId('cat21-mint-form')).toBeVisible();
  await tip.clear();
  await tip.pressSequentially('12345');
  await page.getByTestId('cat21-mint-form-submit').click();

  // The cost line comes once the scan of the account's coins, which passes the
  // wallet's request limiter, has settled.
  await expect(page.getByTestId('cat21-cost-tip')).toContainText(/12\s345\ssat/u, {
    timeout: 30_000,
  });
  await page.getByTestId('cat21-confirmation-approve').click();
  // The coins are read once more before the signature. A cold wallet has used
  // its budget of address reads by then, and the read waits for the next window
  // (`ADDRESS_LOOKUP_WINDOW_MS`, 10 s).
  await expect.poll(() => sent.length, { timeout: 30_000 }).toBe(1);
  const { outputs } = await readOnlyPosted(sent);
  expect(outputs).toContainEqual({ address: RECIPIENT, sats: 12_345 });
  expect(outputs[0]).toEqual({ address: minted, sats: 546 });
  expect(outputs.map(output => output.address)).toContain(PAYMENT_ADDRESS);
});
