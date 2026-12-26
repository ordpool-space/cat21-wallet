import { expect } from '@playwright/test';

import { test } from '../../fixtures/fixtures';
import {
  getCatIdAtOutput,
  getCatNumber,
  installRegtestRoutes,
  mintCatViaRawTx,
  newCapture,
  newRegtestAddress,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitForBackendAsk,
} from './regtest-harness';

const PRICE_SATS = 50_000;

/**
 * CAT-21 CREATE BID — real-button proof.
 *
 * create_ask does not broadcast a Bitcoin tx: it publishes a structured
 * ask to the CAT-21 Orderbook. Setup mints a cat the wallet owns (real
 * nLockTime=21 tx). Then the spec CLICKS the create-ask form (cat number + price
 * + payout address) and Approve. The wallet confirms ownership against
 * cat21-ord, builds the ask, signs a real BIP-322 session with its taproot
 * keychain, and POSTs the ask. We prove:
 *
 *   1. OWNERSHIP TRUTH — the persisted ask's catTxid/catVout are the cat's
 *      real on-chain UTXO (the backend cross-checked ownership against the
 *      local cat21-ord before storing it).
 *   2. INTENT TRUTH    — askSats / payTo / ordinalsAddress / network read back
 *      from the backend match what the user typed and the wallet's addresses.
 *
 * NO STUB: backend2.cat21.space is forwarded to the REAL cat21-indexer backend
 * running locally against regtest (BACKEND_NETWORK=regtest, ORD_API_URL -> the
 * local cat21-ord, MariaDB). The backend verifies the wallet's real BIP-322
 * session, cross-checks cat ownership against cat21-ord, and persists the
 * ask; the test reads it back from the backend's own API. Prereqs: bring up
 * the regtest stack AND the backend (see cat21-mint-chain.spec.ts + the harness
 * header). Run: see cat21-mint-chain.spec.ts.
 */
test.describe('CAT-21 create bid (regtest chain truth)', () => {
  test('lists a real owned cat: publishes the correct ask to the orderbook', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }, testInfo) => {
    const capture = newCapture();
    await installRegtestRoutes(context, capture);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);

    const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
    const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');

    // Mint a cat the wallet owns (real nLockTime=21 tx to its taproot addr).
    const catMintTxid = mintCatViaRawTx(ordinalsAddress);
    await waitElectrsSynced();
    const catId = await getCatIdAtOutput(catMintTxid, 0);
    const catNumber = await getCatNumber(catId);

    // Drive the create-ask form (real buttons).
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-create-ask`);
    await page.getByTestId('cat21-create-ask-form').waitFor({ state: 'visible' });
    await page.locator('input[name="catNumber"]').fill(String(catNumber));
    await page.locator('input[name="priceSats"]').fill(String(PRICE_SATS));

    // An ask pays this wallet: the hint says so, another address is
    // refused in the form with the address to use, and Review stays on the form.
    await expect(page.getByTestId('cat21-create-ask-payout-hint')).toBeVisible();
    await page.locator('input[name="paymentAddress"]').fill(newRegtestAddress('bech32'));
    await expect(
      page.getByText(`Use this wallet's payment address (${paymentAddress})`)
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('create-ask-foreign-payout.png'),
      fullPage: true,
    });
    await page.getByTestId('cat21-create-ask-form-submit').click();
    await expect(page.getByTestId('cat21-create-ask-form')).toBeVisible();

    await page.locator('input[name="paymentAddress"]').fill(paymentAddress);
    await expect(page.getByText("Use this wallet's payment address")).toHaveCount(0);
    await expect(page.getByText('Please fix the highlighted fields.')).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath('create-ask-own-payout.png'),
      fullPage: true,
    });
    await page.getByTestId('cat21-create-ask-form-submit').click();

    // Approve → build ask → resolve cat → BIP-322 session sign → POST.
    // Retry only over the transient cat-not-yet-loaded race; the publish state
    // machine then replaces the dialog and drives to success.
    const approve = page.getByTestId('cat21-confirmation-approve');
    const errorLabel = page.getByTestId('cat21-confirmation-error');
    const done = page.getByTestId('orderbook-publish-done');
    const publishError = page.getByTestId('orderbook-publish-error-close');
    await approve.waitFor({ state: 'visible' });
    await expect
      .poll(
        async () => {
          if (await done.isVisible().catch(() => false)) return 'done';
          if (await publishError.isVisible().catch(() => false)) {
            throw new Error('orderbook publish reported an error');
          }
          if (await errorLabel.isVisible().catch(() => false)) {
            const detail = (await errorLabel.textContent()) ?? '';
            if (!/cat-utxo-resolve-failed|cat-data-not-loaded/.test(detail)) {
              throw new Error(`create-ask rejected: ${detail}`);
            }
          }
          if (await approve.isEnabled().catch(() => false)) {
            await approve.click().catch(() => undefined);
          }
          return 'pending';
        },
        { timeout: 60_000, intervals: [1500], message: 'ask never reached success' }
      )
      .toBe('done');

    // The wallet POSTed to the REAL backend. Read the persisted ask back
    // from the backend's database (not the request we sent) to prove it landed.
    const askPost = capture.orderbookPosts.find(p => p.path === '/api/v1/asks');
    if (!askPost) throw new Error('no ask was POSTed to the orderbook backend');
    const postedCatNumber = (JSON.parse(askPost.body) as { catNumber: number }).catNumber;
    // The ask names the cat the person typed in by its number.
    expect(postedCatNumber).toBe(catNumber);

    const ask = await waitForBackendAsk(postedCatNumber);
    // The backend independently verified the BIP-322 session AND cross-checked
    // cat ownership against the local cat21-ord before persisting; these assert
    // exactly what it stored.
    // INTENT TRUTH: price + payout + owner match what the user typed.
    expect(ask.network).toBe('regtest');
    expect(ask.askSats).toBe(PRICE_SATS);
    expect(ask.payTo).toBe(paymentAddress);
    expect(ask.ordinalsAddress).toBe(ordinalsAddress);
    // OWNERSHIP TRUTH: the persisted ask points at the cat's real on-chain UTXO.
    expect(ask.catTxid).toBe(catMintTxid);
    expect(ask.catVout).toBe(0);
  });
});
