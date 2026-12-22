import { type Page, expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEDGER_LABELS, keepNumbersOnOneLine, rareSatInSentence } from 'ordpool-sdk/core';
import { seedCatCoin, seedDirtyCoin, seedInscribedCoin } from 'ordpool-sdk/e2e';

import { test } from '../../fixtures/fixtures';
import { expectCostLine } from './cost-line-expect';
import {
  fundCleanCoin,
  installRegtestRoutes,
  landingRareSatOf,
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
 *   2. RARE SAT (`asset-notice`): sole covering coin opens on a RARE SAT, the
 *      sat the new cat goes onto. The cat goes to the wallet's own ordinals
 *      address, so the rare sat stays the wallet's own: the SDK tells it in the
 *      landing's information line, the funding notice leaves it out, and
 *      Approve stays live. A
 *      one-address block cannot arise on this separate-address wallet; the
 *      blocks that can (a coin whose scan failed,
 *      or whose assets the scan did not name) are pinned at the wallet <-> SDK
 *      seam by `funding-topology-contract.spec.ts`.
 *   2b. LANDING (inscription): sole covering coin carries an inscription on its
 *      first sat, where the new cat lands, and the cat goes to the wallet's own
 *      ordinals address: the inscription stays the wallet's own, so the SDK
 *      tells it in the landing's information line (its id shortened in the
 *      middle, together with the rare sat that sat is, if any), the funding
 *      notice names neither, and Approve stays live.
 *      `seedDirtyCoin` seeds it through an ord wallet of its own (a name unique
 *      to the call), so it draws on no other spec's coins.
 *   3. INSUFFICIENT: no covering coin, add-funds notice, Approve held; a clean
 *      coin that arrives enables it in the open dialog.
 *
 * Fresh mnemonic per test. Prereq: regtest stack with full ord (:8081),
 * `--with-ord-stock`.
 */

const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

const CLEAN_FUNDING_BTC = 0.001; // 100_000 sats, well above a mint's need
const DIRTY_SATS = 10_000; // covers a mint; the sole coin in the notice case

/** Stash a manual mint intent and open its dialog at the 390px popup width. */
async function openMintDialog(
  page: Page,
  extensionId: string,
  recipient: string,
  feeRate = 5
): Promise<void> {
  const requestId = `funding-capture-${Date.now()}`;
  // mode:'manual' so the route renders the human dialog and WAITS (autoconfirm
  // fires only for mcp-nmh + autonomous). transport 'popup' models Path 2.
  await stashCat21Request(page, requestId, { recipient, feeRate, mode: 'manual' }, 'popup');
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

    const clean = await fundCleanCoin(fundingAddress, CLEAN_FUNDING_BTC);
    // The preview reads `ready` only once ord has indexed the coin as clean;
    // wait for that so the popup does not race an unindexed read into a block.
    await waitOutpointClassifiedClean(clean.outpoint);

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

  test('RARE SAT: the only covering coin opens on a rare sat, the sat the new cat goes onto: told in the landing information, not in the notice, Approve live', async ({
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

    // The rare sat the coin opens on, as the index reports it: the seeded coin
    // descends from a coinbase, so its first sat is a block's first sat.
    const rare = await landingRareSatOf(dirty.outpoint);
    if (rare == null) throw new Error(`${dirty.outpoint} opens on no rare sat`);
    // It is the sat the seed put there: ord names that sat by its number.
    expect(rare.sat).toBe(dirty.assetId);

    await openMintDialog(page, extensionId, recipient);

    // The justification: the SDK's information line for a rare sat on the
    // landing sat, word for word, built here from the index's answer.
    await expect(page.getByTestId('cat21-mint-landing-info-line')).toHaveText([
      `The new cat is minted on ${rareSatInSentence(rare)}. The rare sat is not lost: it stays yours and now carries the new cat.`,
    ]);
    // The rare sat is all the coin carries, and the information line tells it:
    // the funding notice is not shown, so no row names the rare sat.
    await expect(page.getByTestId('cat21-funding-notice')).toHaveCount(0);
    await expect(
      page.getByTestId('cat21-funding-notice-asset').filter({ hasText: `block\u00A0${rare.block}` })
    ).toHaveCount(0);
    // The gate: information never holds Approve.
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-notice-popup-390.png') });
  });

  test('LANDING (inscription): the only covering coin carries an inscription on the sat the new cat goes onto: told in the landing information, not in the notice, Approve live', async ({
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
    // preview's sole candidate is the dirty coin, and the new cat lands on the
    // inscription's sat.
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
    // The rare sat the coin opens on, if any, as the index reports it.
    const rare = await landingRareSatOf(dirty.outpoint);

    await openMintDialog(page, extensionId, recipient);

    // The justification: the landing's information line names THIS inscription,
    // its id shortened in the middle, first and last eight characters around an
    // ellipsis; built here from the id, not with the UI's own helper. The cat
    // goes to the wallet's own ordinals address, so the inscription stays the
    // wallet's own: the SDK's sentence for that, word for word.
    const shortId = `${dirty.assetId.slice(0, 8)}…${dirty.assetId.slice(-8)}`;
    const info = page.getByTestId('cat21-mint-landing-info-line');
    await expect(info).toHaveText([
      rare
        ? `The new cat is minted on the sat of Inscription ${shortId}, which is also ${rareSatInSentence(rare)}. Neither is lost: both stay yours, and the sat now also carries the new cat.`
        : `The new cat is minted on the sat of Inscription ${shortId}. It is not lost: it stays yours and now also carries the new cat.`,
    ]);
    // The line is plain text: it carries no element of its own for the id and no
    // `title` with the full id, so the identifier face is not asserted here.
    // The funding notice leaves the inscription out (the SDK's landingCovered
    // cut): no asset row names it, and the full id is nowhere in the notice.
    await expect(
      page.getByTestId('cat21-funding-notice-asset').filter({ hasText: shortId })
    ).toHaveCount(0);
    await expect(
      page.locator(`[data-testid="cat21-funding-notice"] [title="${dirty.assetId}"]`)
    ).toHaveCount(0);
    // Nor does any row name the rare sat; with both told in the information
    // line, the coin carries nothing else, so the notice is not shown at all.
    if (rare) {
      await expect(
        page
          .getByTestId('cat21-funding-notice-asset')
          .filter({ hasText: `block\u00A0${rare.block}` })
      ).toHaveCount(0);
    }
    await expect(page.getByTestId('cat21-funding-notice')).toHaveCount(0);
    // The gate: information never holds Approve.
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-notice-inscription-popup-390.png') });
  });

  test('INSUFFICIENT: no covering coin: the reason beside a held Approve; a clean coin that arrives enables it in the open dialog', async ({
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
    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');
    await waitElectrsSynced();

    await openMintDialog(page, extensionId, recipient);

    const notice = page.getByTestId('cat21-funding-notice-insufficient');
    await notice.waitFor({ state: 'visible', timeout: 30_000 });
    await expect(page.getByTestId('cat21-funding-notice-reason')).toHaveText(
      'Not enough spendable Bitcoin to cover this action’s postage and network fee. Add funds to the payment address. This window finds them by itself once they are confirmed, so you can leave it open.'
    );
    const approve = page.getByTestId('cat21-confirmation-approve');
    await expect(approve).toBeDisabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-insufficient-popup-390.png') });

    // The dialog stays open and reads the coins every 30 seconds.
    const dialogUrl = page.url();
    const clean = await fundCleanCoin(fundingAddress, CLEAN_FUNDING_BTC);
    await waitOutpointClassifiedClean(clean.outpoint);
    await expect(approve).toBeEnabled({ timeout: 90_000 });
    await expect(notice).toHaveCount(0);
    expect(page.url()).toBe(dialogUrl);
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-coin-arrived-popup-390.png') });
  });

  test('FEE: the only covering coin carries a cat in its last sats, which the fee takes: the SDK’s sentence and a box, Approve held until the tick', async ({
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

    // A 15 000-sat coin with the cat at 14 454, as far back as the seed puts
    // it: at 10 sat/vB the mint's fee takes the coin's last sats, the cat's
    // among them (the SDK's own regtest case for this loss).
    const coin = await seedCatCoin({
      ordinalsAddress: fundingAddress,
      valueSats: 15_000,
      extras: { catOffset: 14_454 },
    });
    const outpoint = `${coin.txid}:${coin.vout}`;
    mine(3);
    await waitElectrsSynced();
    await waitOutputIndexed(coin.txid, coin.vout);
    await waitOutpointClassifiedDirty(outpoint);

    await openMintDialog(page, extensionId, recipient, 10);

    // The justification: the SDK's sentence above the box and its statement,
    // word for word.
    await expect(page.getByTestId('cat21-mint-landing-message')).toHaveText(
      `The coin paying for this mint carries Cat #${coin.cat.catNumber}, which leaves your wallet with this transaction. Confirm it below to use this coin.`
    );
    await expect(page.getByTestId('cat21-asset-consent-statement')).toHaveText([
      keepNumbersOnOneLine(
        `I know that Cat #${coin.cat.catNumber} goes to the miner as fee and is lost.`
      ),
    ]);
    // The gate: one unticked box holds Approve; the tick releases it. Not clicked.
    const box = page.getByTestId('cat21-asset-consent-checkbox');
    await expect(box).toHaveCount(1);
    await expect(box).not.toBeChecked();
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-fee-box-popup-390.png') });
    await box.check();
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
  });

  test('CHANGE: the only covering coin carries an inscription that comes home as change: the notice names it, no box, Approve live', async ({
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

    // A 20 000-sat coin with the inscription at 10 000: past the new cat's
    // 546 sats, inside the change, which goes back to the payment address.
    const coin = await seedInscribedCoin({
      address: fundingAddress,
      valueSats: 20_000,
      inscriptionAt: 10_000,
    });
    const outpoint = `${coin.txid}:${coin.vout}`;
    mine(3);
    await waitElectrsSynced();
    await waitOutputIndexed(coin.txid, coin.vout);
    await waitOutpointClassifiedDirty(outpoint);

    await openMintDialog(page, extensionId, recipient);

    // The justification: the notice names the inscription, its id shortened
    // in the middle; nothing asks for a confirmation.
    const shortId = `${coin.inscriptionId.slice(0, 8)}…${coin.inscriptionId.slice(-8)}`;
    await expect(
      page.getByTestId('cat21-funding-notice-asset').filter({ hasText: shortId })
    ).toHaveCount(1);
    await expect(page.getByTestId('cat21-asset-consent-checkbox')).toHaveCount(0);
    // A mint traced every asset on the coin: the notice says it comes back.
    await expect(page.getByTestId('cat21-funding-notice-sentence')).toHaveText(
      'They leave the coin and come back to you, so they stay yours.'
    );
    // The gate: the change is the wallet's own, Approve stays live.
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-change-notice-popup-390.png') });
  });
});
