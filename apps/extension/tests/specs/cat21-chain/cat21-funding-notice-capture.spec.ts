import { type Page, expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEDGER_LABELS } from 'ordpool-sdk/core';
import { seedDirtyCoin } from 'ordpool-sdk/e2e';

import { test } from '../../fixtures/fixtures';
import { expectCostLine, expectIdentifierFace, renderedFontsOf } from './cost-line-expect';
import {
  fundAddress,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  readReceiveAddress,
  stashCat21Request,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitOutpointClassifiedClean,
  waitOutpointClassifiedDirty,
  waitOutputIndexed,
} from './regtest-harness';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Captures the manual mint funding preview's three states at 390px against real
 * regtest data (production `useCat21FundingPreview` -> `simulateMint`):
 *   1. SAFE (`ready`): clean coin, no notice, Approve live.
 *   2. NOTICE (`asset-notice`): sole covering coin is a RARE SAT, named, Approve
 *      live. A rare sat is not cat-protected, so it reaches the preview. A
 *      one-address block cannot arise on this separate-address wallet; the
 *      blocks that can (a coin whose scan failed,
 *      or whose assets the scan did not name) are pinned at the wallet <-> SDK
 *      seam by `funding-topology-contract.spec.ts`.
 *   2b. NOTICE (inscription): sole covering coin carries an inscription; the
 *      notice names it by its id (shortened in the middle, as the dialog shows
 *      it) and Approve stays live. `seedDirtyCoin` seeds it through an ord
 *      wallet of its own (a name unique to the call), so it draws on no other
 *      spec's coins.
 *   3. INSUFFICIENT: no covering coin, add-funds notice, Approve live.
 *
 * Fresh mnemonic per test. Prereq: regtest stack with full ord (:8081),
 * `--with-ord-stock`.
 */

const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

const CLEAN_FUNDING_BTC = 0.001; // 100_000 sats, well above a mint's need
const DIRTY_SATS = 10_000; // covers a mint; the sole coin in the notice case

/** Stash a manual mint intent and open its dialog at the 390px popup width. */
async function openMintDialog(page: Page, extensionId: string, recipient: string): Promise<void> {
  const requestId = `funding-capture-${Date.now()}`;
  // mode:'manual' so the route renders the human dialog and WAITS (autoconfirm
  // fires only for mcp-nmh + autonomous). transport 'popup' models Path 2.
  await stashCat21Request(page, requestId, { recipient, feeRate: 5, mode: 'manual' }, 'popup');
  await page.setViewportSize({ width: 420, height: 860 });
  await page.goto(
    `chrome-extension://${extensionId}/action-popup.html#/cat21-mint-confirm?cat21RequestId=${requestId}`
  );
  await page.getByTestId('cat21-confirmation-approve').waitFor({ state: 'visible' });
  await page.getByTestId('cat21-confirmation-rows').waitFor({ state: 'visible' });
}

test.describe('CAT-21 mint funding-safety notice (manual Path 2, regtest)', () => {
  test('SAFE: a clean coin funds the mint — no notice, Approve live', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);

    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');

    const cleanTxid = fundAddress(fundingAddress, CLEAN_FUNDING_BTC);
    mine(3);
    await waitElectrsSynced();
    const cleanTx = await getEsploraTx(cleanTxid);
    const cleanVout = cleanTx.vout.findIndex(o => o.scriptpubkey_address === fundingAddress);
    expect(cleanVout).toBeGreaterThanOrEqual(0);
    await waitOutputIndexed(cleanTxid, cleanVout);
    // The preview reads `ready` only once ord has indexed the coin as clean;
    // wait for that so the popup does not race an unindexed read into a block.
    await waitOutpointClassifiedClean(`${cleanTxid}:${cleanVout}`);

    await openMintDialog(page, extensionId, recipient);

    // The CTA is HELD while the scan is in flight and enables only once the
    // preview resolves to `ready` — so waiting for it to enable is a positive
    // proof of a resolved safe funding (a dead/errored preview keeps it held).
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await expect(page.getByTestId('cat21-funding-notice')).toHaveCount(0);
    await expect(page.getByTestId('cat21-funding-notice-insufficient')).toHaveCount(0);
    await expect(page.getByTestId('cat21-funding-notice-unavailable')).toHaveCount(0);
    await expect(page.getByTestId('cat21-funding-notice-checking')).toHaveCount(0);
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-safe-popup-390.png') });
    await expectCostLine(
      page,
      [
        { testId: 'cat21-cost-part-cat', label: LEDGER_LABELS.newAsset('cat') },
        { testId: 'cat21-cost-part-fee', label: LEDGER_LABELS.networkFee },
      ],
      'Mint for'
    );
    // The new cat's sats in their own cell, their fiat value in the next.
    await expect(page.getByTestId('cat21-cost-part-cat')).toHaveText(/^546[ \u00A0]sat$/u);
    await expect(page.getByTestId('cat21-cost-part-cat-fiat')).toHaveText(/^\$\d+\.\d{2}$/u);
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-kosten-details-390.png') });
  });

  test('NOTICE: the only covering coin carries a rare sat — named, Approve live', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);

    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');

    // ONLY coin in the pool: a rare-sat coin that covers the mint. A rare sat is
    // not cat-protected, so it reaches the preview and the four-class scan flags it.
    const dirty = await seedDirtyCoin({
      asset: 'rareSat',
      address: fundingAddress,
      valueSats: DIRTY_SATS,
    });
    expect(dirty.assetId.length).toBeGreaterThan(0);
    mine(3);
    await waitElectrsSynced();
    await waitOutputIndexed(dirty.txid, dirty.vout);
    await waitOutpointClassifiedDirty(dirty.outpoint);

    await openMintDialog(page, extensionId, recipient);

    const notice = page.getByTestId('cat21-funding-notice');
    await notice.waitFor({ state: 'visible', timeout: 30_000 });
    // The rare sat is NAMED (an asset row is present), not merely counted.
    await expect(page.getByTestId('cat21-funding-notice-asset').first()).toBeVisible();
    // A separate-payment-address wallet proceeds: Approve stays live.
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-notice-popup-390.png') });
  });

  test('NOTICE (inscription): the only covering coin carries an inscription, named by its id, Approve live', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);

    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');

    // ONLY coin in the pool: an inscription coin that covers the mint, so the
    // preview's sole candidate is the dirty coin and the notice must name it.
    const dirty = await seedDirtyCoin({
      asset: 'inscription',
      address: fundingAddress,
      valueSats: DIRTY_SATS,
    });
    expect(dirty.assetId).toMatch(/^[0-9a-f]{64}i\d+$/);
    mine(3);
    await waitElectrsSynced();
    await waitOutputIndexed(dirty.txid, dirty.vout);
    await waitOutpointClassifiedDirty(dirty.outpoint);

    await openMintDialog(page, extensionId, recipient);

    // The justification: the notice names THIS inscription. The dialog shows its
    // id shortened in the middle, first and last eight characters around an
    // ellipsis; built here from the id, not with the UI's own helper.
    const notice = page.getByTestId('cat21-funding-notice');
    await notice.waitFor({ state: 'visible', timeout: 30_000 });
    // The coin can carry more than the inscription (on regtest its sat is often
    // an uncommon one, which gets its own row), so the inscription row is found
    // by its text: exactly one, and first, as the notice lists inscriptions first.
    const shortId = `${dirty.assetId.slice(0, 8)}…${dirty.assetId.slice(-8)}`;
    const rows = notice.getByTestId('cat21-funding-notice-asset');
    await expect(rows.filter({ hasText: shortId })).toHaveCount(1);
    // The SDK's line names the class first: "Inscription <id>".
    await expect(rows.first()).toHaveText(`Inscription ${shortId}`);
    // The full id is one hover away (FAMILY_UX: shortened in the middle, full in `title`).
    await expect(rows.first()).toHaveAttribute('title', dirty.assetId);
    // The shortened id is an identifier (FORM-CONCEPT "Identifiers"): Fira Code,
    // its label "Inscription" stays in the line's own face.
    const idPart = rows.first().getByTestId('cat21-funding-notice-asset-id');
    await expect(idPart).toHaveText(shortId);
    await expectIdentifierFace(idPart);
    // The line draws in exactly two faces: the notice sentence's (body.02) for
    // "Inscription", Fira Code for the id. A label in Fira Code would leave
    // the body face out.
    const bodyFace = await renderedFontsOf(notice.getByTestId('cat21-funding-notice-layout'));
    const idFace = await renderedFontsOf(idPart);
    expect(bodyFace).not.toContain('Fira Code');
    expect(await renderedFontsOf(rows.first())).toBe([bodyFace, idFace].sort().join(', '));
    // The gate: a separate-payment-address wallet may proceed after the notice.
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-notice-inscription-popup-390.png') });
  });

  test('INSUFFICIENT: no covering coin — add-funds notice, Approve live', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);

    // A fresh, UNFUNDED wallet: nothing covers the mint.
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');
    await waitElectrsSynced();

    await openMintDialog(page, extensionId, recipient);

    const notice = page.getByTestId('cat21-funding-notice-insufficient');
    await notice.waitFor({ state: 'visible', timeout: 30_000 });
    // No covering coin to lose, so a click is safe (the service blocks it, and a
    // cap violation would surface first): Approve stays live.
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-insufficient-popup-390.png') });
  });
});
