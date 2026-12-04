import { type Locator, type Page, expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAT21_POSTAGE_SATS,
  COST_LINE_LABELS,
  LEDGER_LABELS,
  NBSP,
  feeSatsAtRate,
  formatRunePile,
} from 'ordpool-sdk/core';
import { ORD_STOCK_URL, fundCommonSats, seedDirtyCoin, seedRuneCoin } from 'ordpool-sdk/e2e';

import { test } from '../../fixtures/fixtures';
import {
  expectCostLine,
  expectIdentifierFace,
  openCoinList,
  usdAtFixturePrice,
} from './cost-line-expect';
import {
  approveUntilBroadcast,
  fundAddress,
  getAddressUtxos,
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

/** The fee rate every mint dialog in this spec asks for, in sat/vB. */
const MINT_FEE_RATE = 5;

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
    { recipient, feeRate: MINT_FEE_RATE, mode: 'manual', ...(tip ? { tip } : {}) },
    'popup'
  );
  await page.setViewportSize({ width: 420, height: 1100 });
  await page.goto(
    `chrome-extension://${extensionId}/action-popup.html#/cat21-mint-confirm?cat21RequestId=${requestId}`
  );
  await page.getByTestId('cat21-confirmation-approve').waitFor({ state: 'visible' });
}

/**
 * Fund the address with one coin on common sats, wait until electrs and ord
 * have indexed it clean. A regtest coinbase's first sat is uncommon, and a
 * plain send can drop it onto the payment output; the SDK's `fundCommonSats`
 * puts the change first, so that sat stays in the change.
 */
async function fundCleanCoin(address: string, amountBtc: number): Promise<string> {
  const before = new Set((await getAddressUtxos(address)).map(u => `${u.txid}:${u.vout}`));
  await fundCommonSats(address, amountBtc);
  const sats = Math.round(amountBtc * 1e8);
  const coin = (await getAddressUtxos(address)).find(
    u => u.value === sats && !before.has(`${u.txid}:${u.vout}`)
  );
  if (!coin) throw new Error(`fundCleanCoin: no new ${sats}-sat coin at ${address}`);
  const outpoint = `${coin.txid}:${coin.vout}`;
  await waitOutputIndexed(coin.txid, coin.vout);
  await waitOutpointClassifiedClean(outpoint);
  return outpoint;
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

/**
 * The longest rune name ord allows, u128::MAX as ord displays it (28
 * letters, `cat21-ord/crates/ordinals/src/rune.rs`), with a "•" between every
 * two letters, has no break point; written into an asset line for the
 * measurement and put back after, it must stay inside its card (FORM-CONCEPT:
 * asset lines break anywhere). Names the line when its text runs past
 * the card, or when there is no text to measure.
 */
async function longRuneNameOverflow(line: Locator, card: Locator): Promise<string[]> {
  const cardBox = await card.boundingBox();
  if (cardBox == null) throw new Error('the card is not on screen');
  return line.evaluate((el, cardRight) => {
    const original = el.textContent;
    el.textContent = `Rune ${'BCGDENLQRQWDSLRUGSNLBTMFIJAV'.split('').join('\u2022')} 999.5\u00a0@`;
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter(r => r.width > 0);
    const out: string[] = [];
    const textRight = Math.max(...rects.map(r => r.right));
    if (rects.length === 0) out.push('the asset line shows no text to measure');
    else if (textRight > cardRight + 0.5) {
      out.push(`the asset line runs ${(textRight - cardRight).toFixed(1)} px past its card`);
    }
    el.textContent = original;
    return out;
  }, cardBox.x + cardBox.width);
}

/** The number in "1 311 sat" or "153 vB" (spaces and no-break spaces between groups). */
function satsOf(text: string): number {
  const digits = text.replace(/[^\d]/gu, '');
  if (digits === '') throw new Error(`no number in "${text}"`);
  return Number(digits);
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
    await expectCostLine(
      page,
      [
        { testId: 'cat21-cost-part-cat', label: LEDGER_LABELS.newAsset('cat') },
        { testId: 'cat21-cost-part-fee', label: LEDGER_LABELS.networkFee },
      ],
      'Mint for'
    );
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
    // Details names the tip as its own row, its label in full at popup width.
    await expectCostLine(
      page,
      [
        { testId: 'cat21-cost-part-cat', label: LEDGER_LABELS.newAsset('cat') },
        {
          testId: 'cat21-cost-part-tip',
          label: `Tip to ${tipAddress.slice(0, 8)}…${tipAddress.slice(-8)}`,
        },
        { testId: 'cat21-cost-part-fee', label: LEDGER_LABELS.networkFee },
      ],
      'Mint for'
    );
  });

  test('a coin too small for a change output shows the leftover under the network fee', async ({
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

    // The fee a roomy coin pays for the mint, as the dialog shows it.
    await fundCleanCoin(fundingAddress, 0.001);
    await openMintDialog(page, extensionId, recipient);
    await page.getByTestId('cat21-cost-you-pay').waitFor({ state: 'visible', timeout: 30_000 });
    await page.getByTestId('cat21-cost-details-toggle').click();
    const roomyFee = satsOf((await page.getByTestId('cat21-cost-part-fee').textContent()) ?? '');

    // One sat short of the cat plus that fee: no change output fits, so the
    // fee takes the whole remainder, more than the rate asks for.
    const tightSats = CAT21_POSTAGE_SATS + roomyFee - 1;
    const tight = await fundCleanCoin(fundingAddress, tightSats / 1e8);
    await openMintDialog(page, extensionId, recipient);
    await openCoinList(page);
    await pickerRow(page, tight).getByTestId('cat21-funding-picker-pick').click();
    await expect(pickerRow(page, tight)).toHaveAttribute('data-selected', 'true');
    // The cost line pays from the picked coin (Details opened when closed:
    // the line re-renders with the new preview).
    await expect.poll(() => paidFrom(page), { timeout: 30_000 }).toBe(tight);

    // The main rows add up to "You pay"; the leftover sits under the fee.
    await expectCostLine(
      page,
      [
        { testId: 'cat21-cost-part-cat', label: LEDGER_LABELS.newAsset('cat') },
        { testId: 'cat21-cost-part-fee', label: LEDGER_LABELS.networkFee },
      ],
      'Mint for'
    );
    await expect(page.getByTestId('cat21-cost-part-change')).toHaveCount(0);
    // What the fee pays over the rate at the size built, from the dialog's
    // own fee and size and the intent's rate.
    const fee = satsOf((await page.getByTestId('cat21-cost-part-fee').textContent()) ?? '');
    const vsize = satsOf((await page.getByTestId('cat21-cost-vsize').textContent()) ?? '');
    const leftover = satsOf(
      (await page.getByTestId('cat21-cost-part-leftover').textContent()) ?? ''
    );
    expect(leftover).toBe(fee - feeSatsAtRate(vsize, MINT_FEE_RATE));
    expect(leftover).toBeGreaterThan(0);
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-leftover-390.png') });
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
    await expect(page.getByTestId('cat21-funding-picker-title')).toHaveText(
      COST_LINE_LABELS.payFromHeading
    );
    const cleanRow = pickerRow(page, clean);
    await expect(cleanRow.getByTestId('cat21-funding-picker-recommended')).toHaveText(
      'Recommended'
    );
    await expect(cleanRow.getByTestId('cat21-funding-picker-content')).toHaveText('Plain bitcoin');
    // The fee and the shortened outpoint on lines of their own, so two cards
    // can be told apart.
    await expect(cleanRow.getByTestId('cat21-funding-picker-fee')).toHaveText(
      /^Fee[ \u00A0]\d[\d \u00A0]*[ \u00A0]sat$/u
    );
    const outpointLine = cleanRow.getByTestId('cat21-funding-picker-outpoint');
    await expect(outpointLine).toHaveText(shortOutpoint(clean));
    await expect(outpointLine).toHaveAttribute('title', clean);
    // The outpoint is an identifier: Fira Code (the face only).
    await expectIdentifierFace(outpointLine);
    const dirtyRow = pickerRow(page, dirty.outpoint);
    await expect(dirtyRow.getByTestId('cat21-funding-picker-asset')).toHaveCount(1);
    await expect(dirtyRow.getByTestId('cat21-funding-picker-asset')).toHaveText(
      /^[A-Z][a-z]+ sat from block[ \u00A0]\d+$/u
    );
    // A named-asset coin may be picked: the person decides with the facts in view.
    await expect(dirtyRow.getByTestId('cat21-funding-picker-pick')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-picker-open-390.png') });
  });

  test('a rune coin shows its amount on the card and, once picked, in the notice', async ({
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
    // A real etched rune on a smaller funding coin: the clean coin stays the
    // recommendation, the rune coin is listed with its balance.
    // 999.5 of the 1000.00 premine, so the pile shows a fractional digit.
    const rune = await seedRuneCoin({
      address: fundingAddress,
      valueSats: 10_000,
      sendAmount: '999.5',
    });
    const runeOutpoint = `${rune.txid}:${rune.vout}`;
    mine(3);
    await waitElectrsSynced();
    await waitOutputIndexed(rune.txid, rune.vout);
    await waitOutpointClassifiedDirty(runeOutpoint);

    // The balance ord reports for THIS coin, rendered as ord renders the pile
    // (formatRunePile). Divisibility above 0, so the decimal shift is part of
    // what is checked.
    const output: {
      runes?: Record<string, { amount: number; divisibility: number; symbol: string }>;
    } = await (
      await fetch(`${ORD_STOCK_URL}/output/${runeOutpoint}`, {
        headers: { Accept: 'application/json' },
      })
    ).json();
    const balance = output.runes?.[rune.runeName];
    if (!balance) throw new Error(`ord reports no ${rune.runeName} balance on ${runeOutpoint}`);
    expect(balance.divisibility).toBeGreaterThan(0);
    // The coin holds what was sent: 999.5 at divisibility 2 is 99950 base units.
    expect(balance.amount).toBe(99_950);
    const pile = formatRunePile({
      amount: String(balance.amount),
      divisibility: balance.divisibility,
      symbol: balance.symbol,
    });
    // The seeder's rune: divisibility 2, symbol "@"; 99950 base units read 999.5.
    expect(pile).toBe(`999.5${NBSP}@`);
    // An ordinary space before the name and the pile, the pile's own NBSP inside.
    const runeLine = `Rune ${rune.runeName} ${pile}`;

    await openMintDialog(page, extensionId, recipient);
    await openCoinList(page);
    await expect(pickerRow(page, clean).getByTestId('cat21-funding-picker-recommended')).toHaveText(
      'Recommended'
    );
    const runeRow = pickerRow(page, runeOutpoint);
    const runeAssets = runeRow.getByTestId('cat21-funding-picker-asset');
    // The rune line is the coin's only named asset on this seed; a second line
    // (a rare sat under it) would change what this test proves.
    await expect(runeAssets).toHaveCount(1);
    await expect(runeAssets).toHaveText(runeLine);
    // toHaveText folds every space kind into one; the exact text pins which.
    expect(await runeAssets.textContent()).toBe(runeLine);
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-picker-rune-390.png') });
    expect(await longRuneNameOverflow(runeAssets, runeRow)).toEqual([]);

    // Picked deliberately: the notice names the same coin with the same amount.
    await runeRow.getByTestId('cat21-funding-picker-pick').click();
    const notice = page.getByTestId('cat21-funding-notice');
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await expect(notice.getByTestId('cat21-funding-notice-heading')).toHaveText(
      'This payment uses a coin that carries assets'
    );
    await expect(notice.getByTestId('cat21-funding-notice-asset')).toHaveCount(1);
    await expect(notice.getByTestId('cat21-funding-notice-asset')).toHaveText(runeLine);
    // A rune line carries no identifier, so nothing in it is set apart.
    await expect(notice.getByTestId('cat21-funding-notice-asset-id')).toHaveCount(0);
    expect(
      await longRuneNameOverflow(notice.getByTestId('cat21-funding-notice-asset'), notice)
    ).toEqual([]);
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await page.screenshot({ path: path.join(OUT_DIR, 'mint-notice-rune-390.png') });
  });
});
