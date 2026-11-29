import { type Page, expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedDirtyCoin } from 'ordpool-sdk/e2e';

import { test } from '../../fixtures/fixtures';
import { expectCostLine, openCoinList, usdAtFixturePrice } from './cost-line-expect';
import {
  approveUntilBroadcast,
  fundAddress,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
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
 * The coin picker of the manual confirm dialog, with the real extension on
 * regtest. The SDK recommends a coin (ord's best fit: the smallest covering
 * clean coin) and the picker lets the person choose another.
 *
 *   1. The mint spends the coin the person PICKED, not the recommended one:
 *      read back from the broadcast transaction's inputs.
 *   2. The picker NAMES what a coin carries (here a rare sat) and marks the
 *      recommended coin, before anything is chosen.
 *
 * Fresh mnemonic per test. Prereq: regtest stack with full ord (:8081),
 * `--with-ord-stock`.
 */

const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

/** Stash a manual mint intent and open its dialog at the popup width. */
async function openMintDialog(
  page: Page,
  extensionId: string,
  recipient: string,
  tip?: { address: string; value: number }
): Promise<void> {
  const requestId = `funding-picker-${Date.now()}`;
  // mode:'manual' so the route renders the human dialog and waits for a click.
  await stashCat21Request(
    page,
    requestId,
    { recipient, feeRate: 5, mode: 'manual', ...(tip ? { tip } : {}) },
    'popup'
  );
  await page.setViewportSize({ width: 420, height: 1100 });
  await page.goto(
    `chrome-extension://${extensionId}/action-popup.html#/cat21-mint-confirm?cat21RequestId=${requestId}`
  );
  await page.getByTestId('cat21-confirmation-approve').waitFor({ state: 'visible' });
}

/** Fund the address with one coin, wait until electrs and ord have indexed it clean. */
async function fundCleanCoin(address: string, amountBtc: number): Promise<string> {
  const txid = fundAddress(address, amountBtc);
  mine(1);
  await waitElectrsSynced();
  const tx = await getEsploraTx(txid);
  const vout = tx.vout.findIndex(o => o.scriptpubkey_address === address);
  expect(vout).toBeGreaterThanOrEqual(0);
  await waitOutputIndexed(txid, vout);
  await waitOutpointClassifiedClean(`${txid}:${vout}`);
  return `${txid}:${vout}`;
}

/**
 * The outpoint of the coin the dialog's cost line says it pays from, or null
 * while there is no line. Opens Details when it is closed (the line remounts
 * whenever the preview runs again).
 */
async function paidFrom(page: Page): Promise<string | null> {
  const toggle = page.getByTestId('cat21-cost-details-toggle');
  if ((await toggle.count()) === 0) return null;
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const coin = page.getByTestId('cat21-cost-paid-from');
  if ((await coin.count()) === 0) return null;
  return coin.getAttribute('title');
}

/** `<txid>:<vout>` as a coin card shortens it: the txid's first and last eight around one ellipsis. */
function shortOutpoint(outpoint: string): string {
  const [txid, vout] = outpoint.split(':');
  return `${txid.slice(0, 8)}…${txid.slice(-8)}:${vout}`;
}

function pickerRow(page: Page, outpoint: string) {
  return page.locator(`[data-testid="cat21-funding-picker-row"][data-outpoint="${outpoint}"]`);
}

test.describe('CAT-21 coin picker on the manual confirm dialog (regtest)', () => {
  test('the mint spends the coin the person picked, not the recommended one', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const capture = newCapture();
    await installRegtestRoutes(context, capture);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);

    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');

    // Two clean coins that both cover a mint. Best fit recommends the smaller.
    const small = await fundCleanCoin(fundingAddress, 0.0003);
    const large = await fundCleanCoin(fundingAddress, 0.001);

    await openMintDialog(page, extensionId, recipient);

    // Closed while the wallet's own choice may proceed; "Change" opens it.
    await page.getByTestId('cat21-cost-you-pay').waitFor({ state: 'visible', timeout: 30_000 });
    await expect(page.getByTestId('cat21-funding-picker-row')).toHaveCount(0);
    await openCoinList(page);

    await expect(page.getByTestId('cat21-funding-picker-row')).toHaveCount(2);
    await expect(
      pickerRow(page, small).getByTestId('cat21-funding-picker-recommended')
    ).toBeVisible();
    await expect(pickerRow(page, small)).toHaveAttribute('data-selected', 'true');
    await expect(
      pickerRow(page, large).getByTestId('cat21-funding-picker-recommended')
    ).toHaveCount(0);

    await pickerRow(page, large).getByTestId('cat21-funding-picker-pick').click();
    // The preview re-runs with the pick; the large coin is now the one spent.
    await expect(pickerRow(page, large)).toHaveAttribute('data-selected', 'true');
    await expect(pickerRow(page, small)).toHaveAttribute('data-selected', 'false');
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-picker-picked-390.png') });

    const mintTxid = await approveUntilBroadcast(page, capture);
    const mintTx = await getEsploraTx(mintTxid);
    expect(mintTx.vin.map(input => `${input.txid}:${input.vout}`)).toEqual([large]);
  });

  test('the balance and the dialog price the same sats at the same rate', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const capture = newCapture();
    await installRegtestRoutes(context, capture);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);
    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');
    // One coin of 100 000 sat is the whole balance.
    await fundCleanCoin(fundingAddress, 0.001);

    // Home prices it at the one rate the wallet has, the fixture's ordpool price.
    await page.goto(`chrome-extension://${extensionId}/index.html#/`);
    const balance = page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText).first();
    const expected = usdAtFixturePrice(100_000).toLocaleString('en-US', {
      style: 'currency',
      currency: 'USD',
    });
    await expect
      .poll(
        async () => {
          await page.reload();
          return ((await balance.textContent()) ?? '').trim();
        },
        { timeout: 60_000, intervals: [3000], message: 'the balance never showed the funded coin' }
      )
      .toBe(expected);

    // The mint dialog prices its amounts at the same rate.
    await openMintDialog(page, extensionId, recipient);
    await expectCostLine(page, ['cat21-cost-part-cat', 'cat21-cost-part-fee'], 'Mint for');
  });

  test('a tipped mint names the tip and where it goes in the cost line itself', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const capture = newCapture();
    await installRegtestRoutes(context, capture);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);
    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');
    await fundCleanCoin(fundingAddress, 0.001);

    const tipAddress = newRegtestAddress('bech32');
    await openMintDialog(page, extensionId, recipient, { address: tipAddress, value: 500 });
    const tip = page.getByTestId('cat21-cost-tip');
    // Closed Details: the line still says that a tip goes, how much, and where.
    await expect(tip).toHaveText(
      `, incl. 500 sat tip to ${tipAddress.slice(0, 8)}…${tipAddress.slice(-8)}`,
      { timeout: 30_000 }
    );
    await expect(tip).toHaveAttribute('title', tipAddress);
    await expect(page.getByTestId('cat21-cost-details')).toHaveCount(0);
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
  });

  test('a dialog opened right after a new coin arrives offers that coin', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const capture = newCapture();
    await installRegtestRoutes(context, capture);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);

    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');

    // The first dialog reads (and caches) a set of one coin.
    const first = await fundCleanCoin(fundingAddress, 0.0003);
    await openMintDialog(page, extensionId, recipient);
    await openCoinList(page);
    await expect(page.getByTestId('cat21-funding-picker-row')).toHaveCount(1);
    await expect(pickerRow(page, first)).toBeVisible();

    // A second coin arrives; the next dialog, opened at once, lists it: the
    // dialog reads the set fresh instead of serving the cached one.
    const secondTxid = fundAddress(fundingAddress, 0.001);
    mine(1);
    await waitElectrsSynced();
    const secondTx = await getEsploraTx(secondTxid);
    const secondVout = secondTx.vout.findIndex(o => o.scriptpubkey_address === fundingAddress);
    expect(secondVout).toBeGreaterThanOrEqual(0);
    const second = `${secondTxid}:${secondVout}`;

    const utxoReadsBefore = capture.utxoResponses;
    await openMintDialog(page, extensionId, recipient);
    // The dialog asked the node for the set again.
    await expect.poll(() => capture.utxoResponses).toBeGreaterThan(utxoReadsBefore);
    await openCoinList(page);
    await expect(page.getByTestId('cat21-funding-picker-row')).toHaveCount(2);
    await expect(pickerRow(page, first)).toBeVisible();
    await expect(pickerRow(page, second)).toBeVisible();
  });

  test('a coin spent by another dialog since the preview is refused, not spent again', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const capture = newCapture();
    await installRegtestRoutes(context, capture);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);
    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const recipient = await readReceiveAddress(page, extensionId, 'btc-taproot');
    // Two clean coins that both cover a mint; best fit recommends the smaller.
    const small = await fundCleanCoin(fundingAddress, 0.0003);
    const large = await fundCleanCoin(fundingAddress, 0.001);

    // Dialog B previews the small coin and waits.
    const second = await context.newPage();
    await second.goto(`chrome-extension://${extensionId}/index.html`);
    await openMintDialog(second, extensionId, recipient);
    await expect.poll(() => paidFrom(second), { timeout: 30_000 }).toBe(small);

    // Dialog A spends that same coin.
    await openMintDialog(page, extensionId, recipient);
    const firstMint = await approveUntilBroadcast(page, capture);
    const firstTx = await getEsploraTx(firstMint);
    expect(firstTx.vin.map(input => `${input.txid}:${input.vout}`)).toEqual([small]);

    // Dialog B still shows the spent coin. Its click reads the set fresh, finds
    // the pinned coin gone, and refuses: nothing is signed or broadcast.
    const broadcastsBefore = capture.txids.length;
    await second.getByTestId('cat21-confirmation-approve').click();
    await expect(second.getByTestId('cat21-confirmation-error')).toHaveText(
      'The funding coin changed since you reviewed it. Check the details and approve again.'
    );
    expect(capture.txids.length).toBe(broadcastsBefore);
    // The preview runs again on the fresh set: it now pays from the large coin.
    await expect.poll(() => paidFrom(second), { timeout: 30_000 }).toBe(large);
  });

  test('the picker names what a coin carries and marks the recommended coin', async ({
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

    const clean = await fundCleanCoin(fundingAddress, 0.001);
    // A smaller coin carrying a rare sat: the clean coin is still recommended,
    // and the picker lists the rare-sat coin with what it carries.
    const dirty = await seedDirtyCoin({
      asset: 'rareSat',
      address: fundingAddress,
      valueSats: 10_000,
    });
    mine(3);
    await waitElectrsSynced();
    await waitOutputIndexed(dirty.txid, dirty.vout);
    await waitOutpointClassifiedDirty(dirty.outpoint);

    await openMintDialog(page, extensionId, recipient);
    await openCoinList(page);

    await expect(page.getByTestId('cat21-funding-picker-row')).toHaveCount(2);
    // Every card string is the SDK's coinCardView, rendered verbatim.
    await expect(page.getByTestId('cat21-funding-picker-title')).toHaveText('Pay from');
    const cleanRow = pickerRow(page, clean);
    await expect(cleanRow.getByTestId('cat21-funding-picker-recommended')).toHaveText(
      'Recommended'
    );
    await expect(cleanRow.getByTestId('cat21-funding-picker-content')).toHaveText('Plain bitcoin');
    // The fee and the shortened outpoint, so two cards can be told apart.
    const meta = cleanRow.getByTestId('cat21-funding-picker-meta');
    await expect(meta).toHaveText(
      new RegExp(`^Fee[ \\u00A0]\\d[\\d \\u00A0]*[ \\u00A0]sat · ${shortOutpoint(clean)}$`)
    );
    await expect(meta).toHaveAttribute('title', clean);
    const dirtyRow = pickerRow(page, dirty.outpoint);
    await expect(dirtyRow.getByTestId('cat21-funding-picker-asset')).toHaveCount(1);
    await expect(dirtyRow.getByTestId('cat21-funding-picker-asset')).toHaveText(
      /^Rare sat · [a-z]+ · block[ \u00A0]\d+$/
    );
    // A named-asset coin may be picked: the person decides with the facts in view.
    await expect(dirtyRow.getByTestId('cat21-funding-picker-pick')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-picker-open-390.png') });
  });
});
