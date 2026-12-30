import { hexToBytes } from '@noble/hashes/utils';
import { type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import {
  mockPlainSendAccount,
  openSendRequest,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';

/**
 * Real-extension proof that the per-account agent-policy CAPS bind the
 * MANUAL (Path 2) cat-flow pipeline, enforced by the running extension
 * with the real keychain + real Redux policy store — not a unit mock.
 *
 * This is the end-to-end complement to the mocked unit specs. It drives
 * the actual surfaces a user takes:
 *   1. the agent-policy wizard sets a per-action cap BELOW the mint's
 *      546-sat postage,
 *   2. the manual mint form builds the intent and hands it to the
 *      Cat21ConfirmRoute,
 *   3. clicking approve runs the real Cat21RpcService pipeline
 *      (validateCat21Operation -> resolveSigningMode -> the cap gate),
 *   4. the cap fires (spend 546 > cap) BEFORE any build/sign/broadcast,
 *      and the running extension surfaces the humanised cap message.
 *
 * "A cap is a cap": manual mode is not a cap-free path. No chain is
 * needed because the rejection happens before the PSBT is built.
 *
 * The coins of the account and the ords' answers for them come from routes. A
 * wallet without the funds holds the button, says why beside it, and opens it
 * by itself once the funds are there.
 */

// A valid mainnet P2TR distinct from the test account's own address, so the
// SDK gate's self-send check doesn't fire first. BIP-350 reference vector.
const RECIPIENT = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

/** The dialog at the width of a phone. */
async function capture(page: Page, name: string) {
  fs.mkdirSync(outDir, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(outDir, `${name}.png`), animations: 'disabled' });
}

/** Saves `sats` as the limit per action, in the real agent-policy wizard. */
async function saveActionLimit(page: Page, extensionId: string, sats: string) {
  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
  await page.getByTestId('cat21-agent-policy-form').waitFor();
  await page.locator('[name="maxSpendPerActionSats"]').fill(sats);
  await page.getByTestId('cat21-agent-policy-save').click();
  await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'detached' });
}

/** Fills the mint form and opens the confirmation dialog. */
async function openMintDialog(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
  await page.getByTestId('cat21-mint-form').waitFor();
  await page.locator('[name="recipient"]').fill(RECIPIENT);
  await page.locator('[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-mint-form-submit').click();
}

type Coins = Parameters<typeof mockPlainSendAccount>[1];

/** Once the funds are there the button opens by itself: the wallet asks every 15 seconds. */
const OPENS_BY_ITSELF = { timeout: 40_000 };

test.describe('CAT-21 caps bind the real manual (Path 2) pipeline', () => {
  let sent: string[];

  test.beforeEach(async ({ context, page, extensionId, onboardingPage }) => {
    sent = await mockPlainSendAccount(context, [paymentCoin('aa', 100_000)]);
    // Prime the page onto an extension context so `chrome.storage` exists
    // before signInWithTestAccount seeds the persisted wallet state.
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
  });

  test('an over-cap manual mint is rejected by the running extension before signing', async ({
    page,
    extensionId,
  }) => {
    // 1. Set a per-action cap of 200 sats (below the 546-sat mint postage)
    //    through the real agent-policy wizard. Persists to the real store.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor();
    // The policy screen says what the allowlist checks for each action
    // (agent-policy-deps.ts, and the cat's address a bid resolves).
    await expect(page.getByTestId('cat21-agent-policy-allowlist-note')).toHaveText(
      "Your own addresses always pass. Every address an action pays or trades with must be on the list, exactly as written: a mint's recipient and tip, a transfer's recipient, an ask's payment address, an accepted bid's buyer addresses, and for a bid the seller and the address the cat sits at."
    );
    const capField = page.locator('[name="maxSpendPerActionSats"]');
    await capField.fill('200');
    await page.getByTestId('cat21-agent-policy-save').click();
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'detached' });

    // 2. Drive a MANUAL mint (spend = 546 postage) via the real mint form.
    //    Submitting client-navigates to the confirm route with the intent.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
    await page.getByTestId('cat21-mint-form').waitFor();
    await page.locator('[name="recipient"]').fill(RECIPIENT);
    await page.locator('[name="feeRate"]').fill('5');
    await page.getByTestId('cat21-mint-form-submit').click();

    // 3. Approve on the confirmation dialog -> the real pipeline runs.
    await page.getByTestId('cat21-confirmation-approve').click();

    // 4. The cap fires in the running extension: 546 > 200. The denial is
    //    surfaced as a humanised sentence (§7.6: no raw code reaches the
    //    user), and nothing was signed or broadcast (the reject happens
    //    before the builder runs).
    // The pipeline runs behind live network calls; the cap denial is
    // deterministic but network-bound in arrival, so wait for the state with a
    // network-sized bound rather than the 5s expect default.
    const error = page.getByTestId('cat21-confirmation-error');
    await expect(error).toBeVisible({ timeout: 20_000 });
    await expect(error).toContainText('per-action spending limit');
    await expect(error).not.toContainText('spend-above-action-cap');
    expect(sent).toEqual([]);
  });

  test('control: the SAME mint with a cap ABOVE the spend is NOT cap-rejected (passes the gate)', async ({
    page,
    extensionId,
  }) => {
    // Controlled contrast with the test above: identical mint, but a
    // per-action cap of 10 000 (ABOVE the 546-sat spend). This proves the
    // cap VALUE is the discriminator, not a blanket "any policy rejects".
    // The mint clears the cap gate: it is built, signed and sent.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor();
    await page.locator('[name="maxSpendPerActionSats"]').fill('10000');
    await page.getByTestId('cat21-agent-policy-save').click();
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'detached' });

    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
    await page.getByTestId('cat21-mint-form').waitFor();
    await page.locator('[name="recipient"]').fill(RECIPIENT);
    await page.locator('[name="feeRate"]').fill('5');
    await page.getByTestId('cat21-mint-form-submit').click();

    await page.getByTestId('cat21-confirmation-approve').click();

    // Passed the cap gate: the mint is sent, and no refusal is shown.
    await expect.poll(() => sent.length, { timeout: 30_000 }).toBe(1);
    expect(btc.Transaction.fromRaw(hexToBytes(sent[0])).lockTime).toBe(21);
    await expect(page.getByTestId('cat21-confirmation-error')).toHaveCount(0);
  });
});

test.describe('a wallet without the funds', () => {
  let coins: Coins;

  test.beforeEach(async ({ context, page, extensionId, onboardingPage }) => {
    test.slow();
    coins = [];
    await mockPlainSendAccount(context, coins);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
  });

  test('holds a mint with the reason beside the button, and opens it once the funds are there', async ({
    page,
    extensionId,
  }) => {
    await openMintDialog(page, extensionId);
    const approve = page.getByTestId('cat21-confirmation-approve');
    const reason = page.getByTestId('cat21-funding-notice-insufficient');

    await expect(reason).toBeVisible({ timeout: 20_000 });
    await expect(reason).toContainText(
      'Add funds to the payment address. This window finds them by itself, so you can leave it open.'
    );
    await expect(approve).toBeDisabled();
    await expect(page.getByTestId('cat21-funding-notice-limit')).toHaveCount(0);
    await capture(page, 'mint-without-funds');

    coins.push(paymentCoin('aa', 100_000));
    await expect(approve).toBeEnabled(OPENS_BY_ITSELF);
    await expect(reason).toHaveCount(0);
  });

  test('says the limit beside the missing funds, before anything is paid in', async ({
    page,
    extensionId,
  }) => {
    await saveActionLimit(page, extensionId, '200');
    await openMintDialog(page, extensionId);

    await expect(page.getByTestId('cat21-funding-notice-insufficient')).toContainText('Add funds', {
      timeout: 20_000,
    });
    await expect(page.getByTestId('cat21-funding-notice-limit')).toContainText(
      'per-action spending limit'
    );
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    await capture(page, 'mint-without-funds-over-limit');
  });

  test('a click that finds the funds gone gets the box alone, and the button opens again with them', async ({
    context,
    page,
    extensionId,
  }) => {
    coins.push(paymentCoin('aa', 100_000));
    await openMintDialog(page, extensionId);
    const approve = page.getByTestId('cat21-confirmation-approve');
    const reason = page.getByTestId('cat21-funding-notice-insufficient');
    await expect(approve).toBeEnabled(OPENS_BY_ITSELF);

    // The window also reads the coins by itself. Held until the click, no such read can
    // find the funds gone first and close the button.
    const clicked = Promise.withResolvers<void>();
    await context.route('**/api/address/**', async route => {
      await clicked.promise;
      await route.fallback();
    });
    await approve.click();
    coins.pop();
    clicked.resolve();
    await expect(reason).toBeVisible({ timeout: 20_000 });
    await expect(approve).toBeDisabled();
    await expect(page.getByTestId('cat21-confirmation-error')).toHaveCount(0);

    coins.push(paymentCoin('bb', 100_000));
    await expect(approve).toBeEnabled(OPENS_BY_ITSELF);
    await expect(reason).toHaveCount(0);
  });

  test('holds a mint while its coins are searched, and opens it with the answer', async ({
    context,
    page,
    extensionId,
  }) => {
    coins.push(paymentCoin('aa', 100_000));
    const reads = Promise.withResolvers<void>();
    await context.route('**/api/address/**', async route => {
      await reads.promise;
      await route.fallback();
    });
    await openMintDialog(page, extensionId);
    const approve = page.getByTestId('cat21-confirmation-approve');

    await expect(page.getByTestId('cat21-funding-notice-checking')).toBeVisible();
    await expect(approve).toBeDisabled();
    await capture(page, 'mint-coins-searched');

    reads.resolve();
    await expect(approve).toBeEnabled(OPENS_BY_ITSELF);
    await expect(page.getByTestId('cat21-funding-notice-checking')).toHaveCount(0);
  });

  test("a site's send request opens once the funds are there", async ({ context, page }) => {
    const { popup, approve, close, seeToEnd } = await openSendRequest(context, page, 70_000);
    await expect(popup.getByText('Available balance insufficient')).toBeVisible({
      timeout: 20_000,
    });
    await expect(popup.getByText('Reject')).toBeVisible();
    await expect(approve).toHaveCount(0);

    coins.push(paymentCoin('aa', 100_000));
    await expect(approve).toBeVisible(OPENS_BY_ITSELF);
    await seeToEnd();
    await expect(approve).toBeEnabled(OPENS_BY_ITSELF);
    await close();
  });
});
