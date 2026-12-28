import { type Page, expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEDGER_LABELS, keepNumbersOnOneLine, rareSatInSentence } from 'ordpool-sdk/core';
import { seedDirtyCoin } from 'ordpool-sdk/e2e';

import { test } from '../../fixtures/fixtures';
import {
  expectCostLine,
  expectIdentifierFace,
  expectProceedsDetails,
  expectProceedsLine,
  openCoinList,
} from './cost-line-expect';
import {
  fundCleanCoin,
  getCatIdAtOutput,
  getCatNumber,
  getEsploraTx,
  installRegtestRoutes,
  landingRareSatOf,
  mine,
  mintCatViaRawTx,
  newCapture,
  newRegtestAddress,
  readReceiveAddress,
  stashCat21Request,
  switchToRegtestNetwork,
  waitEsploraSynced,
  waitOutpointClassifiedDirty,
  waitOutputIndexed,
} from './regtest-harness';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Screenshots of the wallet's cat screens for the family UX review, in the
 * popup size, with the real extension on regtest. Each state is first
 * asserted by its test id, so a picture never shows a state other than the
 * one its name says. File names follow the review folder's scheme
 * (`<screen>-<state>.png`), so a later run writes the same names.
 *
 *   1. Home of a wallet that holds a cat, the "My cats" list, the agent-policy
 *      screen.
 *   2. Transfer and buy with an asset notice: the only covering coin carries a
 *      rare sat.
 *   3. Transfer and buy without a notice (a clean coin covers too), with the
 *      coin picker open; then the bid posted. A wallet of its own, so no
 *      earlier dialog's coin set is in play.
 *   4. An ask published to the orderbook.
 *
 * Mint and transfer have no success screen of their own: after the broadcast
 * the dialog returns to the page it was opened from.
 *
 * Prereq: regtest stack with full ord, cat21-ord and the cat21-indexer backend
 * (see cat21-buy-chain.spec.ts).
 */

const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

const DIRTY_SATS = 30_000; // covers a transfer fee and a bid of BID_SATS + the cat + fee
const BID_SATS = 8_000;
const PRICE_SATS = 50_000;

/**
 * A full-page picture with CSS animations stopped at their end state: the
 * fixture's animation-off style is gone after the first navigation, and a
 * fade-in caught mid-way shows the page washed out.
 */
async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(OUT_DIR, name), fullPage: true, animations: 'disabled' });
}

async function signInFresh(
  page: Page,
  extensionId: string,
  signIn: (mnemonic: string) => Promise<void>
): Promise<{ fundingAddress: string; ordinalsAddress: string }> {
  await page.setViewportSize({ width: 420, height: 860 });
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await signIn(generateMnemonic(wordlist));
  await switchToRegtestNetwork(page, extensionId);
  return {
    fundingAddress: await readReceiveAddress(page, extensionId, 'btc'),
    ordinalsAddress: await readReceiveAddress(page, extensionId, 'btc-taproot'),
  };
}

/** Open a manual (Path 2) confirm dialog for a stashed intent. */
async function openDialog(
  page: Page,
  extensionId: string,
  route: string,
  intent: Record<string, unknown>,
  /** 'popup' for the person's own dialog, 'mcp-nmh' for an agent's intent. */
  transport: 'popup' | 'mcp-nmh' = 'popup'
): Promise<void> {
  const requestId = `ux-capture-${route}-${Date.now()}`;
  await stashCat21Request(page, requestId, { ...intent, mode: 'manual' }, transport);
  await page.goto(
    `chrome-extension://${extensionId}/action-popup.html#/${route}?cat21RequestId=${requestId}`
  );
  await page.getByTestId('cat21-confirmation-approve').waitFor({ state: 'visible' });
}

/** Mint a cat to `address` and return its cat id (the mint txid) once cat21-ord knows it. */
async function catAt(address: string): Promise<string> {
  const mintTxid = await mintCatViaRawTx(address);
  await waitEsploraSynced();
  return getCatIdAtOutput(mintTxid, 0);
}

/** A funding coin carrying a named rare sat, indexed and scanned as dirty; returns its outpoint. */
async function seedRareSatCoin(fundingAddress: string): Promise<string> {
  const dirty = await seedDirtyCoin({
    asset: 'rareSat',
    address: fundingAddress,
    valueSats: DIRTY_SATS,
  });
  mine(3);
  await waitEsploraSynced();
  await waitOutputIndexed(dirty.txid, dirty.vout);
  await waitOutpointClassifiedDirty(dirty.outpoint);
  return dirty.outpoint;
}

/** A cat this wallet owns (to transfer) and one someone else owns (to bid on). */
async function catsToTradeFrom(ordinalsAddress: string) {
  const ownCatId = await catAt(ordinalsAddress);
  const foreignCatId = await catAt(newRegtestAddress('bech32m'));
  const foreignCatNumber = await getCatNumber(foreignCatId);
  return {
    transfer: { catId: ownCatId, recipient: newRegtestAddress('bech32m'), feeRate: 5 },
    buy: {
      catId: foreignCatId,
      expectedCatIds: [foreignCatId],
      expectedInscriptionIds: [],
      catNumber: foreignCatNumber,
      bidSats: BID_SATS,
      sellerPaymentAddress: newRegtestAddress('bech32'),
      feeRate: 5,
    },
  };
}

/**
 * Approve is disabled and drawn faded against Cancel beside it, so a refused
 * action does not look like one that can still go.
 */
async function expectApproveHeld(page: Page): Promise<void> {
  await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
  expect(await computedOpacity(page, 'cat21-confirmation-approve')).toBeLessThanOrEqual(0.5);
  expect(await computedOpacity(page, 'cat21-confirmation-reject')).toBe(1);
}

async function computedOpacity(page: Page, testId: string): Promise<number> {
  return page.getByTestId(testId).evaluate(el => Number(getComputedStyle(el).opacity));
}

/** The dialog shows the asset notice naming the rare sat, Approve live. */
async function expectAssetNotice(page: Page): Promise<void> {
  const notice = page.getByTestId('cat21-funding-notice');
  await notice.waitFor({ state: 'visible', timeout: 30_000 });
  await expect(notice.getByTestId('cat21-funding-notice-asset')).toHaveCount(1);
  await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
  await expect(notice.getByTestId('cat21-funding-notice-choose-coin')).toHaveText(
    'Choose another coin'
  );
  await expect(page.getByTestId('cat21-funding-picker-row')).toHaveCount(0);
}

/** The notice's action opens the coin list. */
async function expectNoticeOpensCoinList(page: Page): Promise<void> {
  await page.getByTestId('cat21-funding-notice-choose-coin').click();
  await expect(page.getByTestId('cat21-funding-picker-row').first()).toBeVisible();
}

/** The dialog shows no notice, its cost line and a closed coin list, Approve live. */
async function expectNoNotice(page: Page): Promise<void> {
  await page.getByTestId('cat21-cost-you-pay').waitFor({ state: 'visible', timeout: 30_000 });
  // The person's own action: no agent line.
  await expect(page.getByTestId('cat21-confirmation-requested-by-agent')).toHaveCount(0);
  await expect(page.getByTestId('cat21-funding-picker-row')).toHaveCount(0);
  await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
  await expect(page.getByTestId('cat21-funding-notice')).toHaveCount(0);
  await expect(page.getByTestId('cat21-funding-notice-insufficient')).toHaveCount(0);
  await expect(page.getByTestId('cat21-funding-notice-unavailable')).toHaveCount(0);
}

/**
 * Open the picker: two coins listed, the clean one recommended AND selected.
 * Each dialog starts collapsed with the SDK's own choice: the confirm route
 * stays mounted between dialogs, and an earlier dialog's open list or picked
 * coin must not carry into this one.
 */
async function openPicker(page: Page): Promise<void> {
  await openCoinList(page);
  await expect(page.getByTestId('cat21-funding-picker-row')).toHaveCount(2);
  const recommended = page
    .getByTestId('cat21-funding-picker-row')
    .filter({ has: page.getByTestId('cat21-funding-picker-recommended') });
  await expect(recommended).toHaveCount(1);
  await expect(recommended.getByTestId('cat21-funding-picker-recommended')).toHaveText(
    'Recommended'
  );
  await expect(recommended).toHaveAttribute('data-selected', 'true');
}

/** Click Approve until `done` shows, over the transient funding/cat loading races only. */
async function approveUntil(page: Page, done: string): Promise<void> {
  const approve = page.getByTestId('cat21-confirmation-approve');
  const errorLabel = page.getByTestId('cat21-confirmation-error');
  const target = page.getByTestId(done);
  await expect
    .poll(
      async () => {
        if (await target.isVisible().catch(() => false)) return true;
        if (
          await page
            .getByTestId('orderbook-publish-error-close')
            .isVisible()
            .catch(() => false)
        ) {
          throw new Error('orderbook publish reported an error');
        }
        if (await errorLabel.isVisible().catch(() => false)) {
          const detail = (await errorLabel.textContent()) ?? '';
          if (
            !/funding-pick-failed|Insufficient funds|cat-utxo-resolve-failed|cat-data-not-loaded/.test(
              detail
            )
          ) {
            throw new Error(`action rejected: ${detail}`);
          }
        }
        if (await approve.isEnabled().catch(() => false)) {
          await approve.click().catch(() => undefined);
        }
        return false;
      },
      { timeout: 90_000, intervals: [1500], message: `never reached ${done}` }
    )
    .toBe(true);
}

test.describe('CAT-21 wallet screens for the UX review (regtest)', () => {
  test('home with a cat, the My cats list, the agent policy', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());
    const { fundingAddress, ordinalsAddress } = await signInFresh(page, extensionId, m =>
      onboardingPage.signInExistingUser(m)
    );
    await fundCleanCoin(fundingAddress, 0.001);
    mine(1);
    // "My cats" lists the cats at both addresses of the account: a cat at the
    // Taproot address, where the wallet receives cats, with its actions, and a
    // cat at the payment address with a note instead, since the wallet
    // transfers and lists a cat only from the Taproot address.
    const taprootCatId = await catAt(ordinalsAddress);
    const paymentCatId = await catAt(fundingAddress);
    // The list reads cat21-ord's address index, which lists a confirmed cat.
    mine(1);
    await waitEsploraSynced();

    await page.goto(`chrome-extension://${extensionId}/index.html#/`);
    await page.getByTestId(HomePageSelectors.HomePageContainer).waitFor({ state: 'visible' });
    await expect(page.getByTestId('cat21-list-home-button')).toBeVisible();
    await expect(page.getByTestId('cat21-mint-home-button')).toBeVisible();
    // Home shows no learn section (no Leather getting-started guide, and with
    // Stacks off no sBTC or Stacking guide), and Leather's promo cards (Stacks,
    // sBTC, mobile app) are not shown.
    await expect(page.getByTestId('tokens-learn')).toHaveCount(0);
    await expect(page.getByText('Getting Started with Leather')).toHaveCount(0);
    await expect(page.getByText('What is sBTC?')).toHaveCount(0);
    await expect(page.getByText('Learn more about stacking')).toHaveCount(0);
    await expect(page.getByText('Lock STX, earn BTC')).toHaveCount(0);
    await expect(page.getByText('Mobile app is here for iOS and Android')).toHaveCount(0);
    await shoot(page, 'home-mit-katzen.png');

    await page.getByTestId('cat21-list-home-button').click();
    const taprootCatRow = page.getByTestId(`cat21-list-cat-id-${taprootCatId}`);
    const paymentCatRow = page.getByTestId(`cat21-list-cat-id-${paymentCatId}`);
    await expect
      .poll(
        async () => {
          if ((await taprootCatRow.count()) === 1 && (await paymentCatRow.count()) === 1) {
            return true;
          }
          await page.reload();
          await page.waitForLoadState('domcontentloaded');
          return false;
        },
        { timeout: 90_000, intervals: [3000], message: 'the cats never appeared in My cats' }
      )
      .toBe(true);
    await expect(page.getByTestId(`cat21-list-transfer-${taprootCatId}`)).toBeVisible();
    await expect(page.getByTestId(`cat21-list-list-${taprootCatId}`)).toBeVisible();
    // A card leads with the cat's image and its number from cat21-ord; the id,
    // shortened in the middle with the full id on hover, follows muted.
    await expect(page.getByTestId('cat21-list-intro')).toHaveText(
      'Your cats. Send one or list it for sale.'
    );
    for (const catId of [taprootCatId, paymentCatId]) {
      await expect(page.getByTestId(`cat21-list-cat-name-${catId}`)).toHaveText(
        `Cat #${await getCatNumber(catId)}`
      );
      await expect(page.getByTestId(`cat21-list-cat-image-${catId}`)).toHaveAttribute(
        'src',
        /^data:image\/svg\+xml/u
      );
    }
    await expect(taprootCatRow).toHaveText(`${taprootCatId.slice(0, 8)}…${taprootCatId.slice(-8)}`);
    await expect(taprootCatRow).toHaveAttribute('title', taprootCatId);
    // The id is an identifier: Fira Code (the face only).
    await expectIdentifierFace(taprootCatRow);
    // Both actions stay inside the card.
    const card = await page.getByTestId(`cat21-list-card-${taprootCatId}`).boundingBox();
    for (const action of ['transfer', 'list']) {
      const button = await page.getByTestId(`cat21-list-${action}-${taprootCatId}`).boundingBox();
      if (card == null || button == null) throw new Error('the card or its action is not laid out');
      expect(button.x + button.width).toBeLessThanOrEqual(card.x + card.width);
    }
    await expect(page.getByTestId(`cat21-list-payment-address-${paymentCatId}`)).toHaveText(
      'At your payment address: it can’t be sent or listed from here.'
    );
    await expect(page.getByTestId(`cat21-list-transfer-${paymentCatId}`)).toHaveCount(0);
    await shoot(page, 'meine-katzen-liste.png');

    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'visible' });
    await expect(page.getByTestId('cat21-agent-policy-save')).toBeVisible();
    await shoot(page, 'agent-policy.png');
  });

  test('transfer and buy with an asset notice: the only covering coin carries a rare sat', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());
    const { fundingAddress, ordinalsAddress } = await signInFresh(page, extensionId, m =>
      onboardingPage.signInExistingUser(m)
    );
    await seedRareSatCoin(fundingAddress);
    const { transfer, buy } = await catsToTradeFrom(ordinalsAddress);

    await openDialog(page, extensionId, 'cat21-transfer-confirm', transfer);
    await expectAssetNotice(page);
    await shoot(page, 'confirm-transfer-asset-notice-raresat.png');
    await expectNoticeOpensCoinList(page);

    await openDialog(page, extensionId, 'cat21-buy-confirm', buy);
    await expectAssetNotice(page);
    await shoot(page, 'confirm-buy-asset-notice-raresat.png');
    await expectNoticeOpensCoinList(page);
  });

  test('transfer and buy without a notice, with the picker open, then the bid posted', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());
    const { fundingAddress, ordinalsAddress } = await signInFresh(page, extensionId, m =>
      onboardingPage.signInExistingUser(m)
    );
    // A clean coin and a rare-sat coin both cover: no notice, two picker rows.
    await seedRareSatCoin(fundingAddress);
    await fundCleanCoin(fundingAddress, 0.001);
    const { transfer, buy } = await catsToTradeFrom(ordinalsAddress);

    await openDialog(page, extensionId, 'cat21-transfer-confirm', transfer);
    await expectNoNotice(page);
    await shoot(page, 'confirm-transfer-ohne-hinweis.png');
    await expectCostLine(
      page,
      [{ testId: 'cat21-cost-part-fee', label: LEDGER_LABELS.networkFee }],
      'Send cat for'
    );
    await shoot(page, 'confirm-transfer-kosten-details.png');
    await openPicker(page);
    await shoot(page, 'confirm-transfer-picker-offen.png');
    // Pick the other coin here. The buy dialog below must start from the SDK's
    // own choice again: a pick belongs to the dialog it was made in.
    const otherRow = page
      .getByTestId('cat21-funding-picker-row')
      .filter({ hasNot: page.getByTestId('cat21-funding-picker-recommended') });
    await otherRow.getByTestId('cat21-funding-picker-pick').click();
    await expect(otherRow).toHaveAttribute('data-selected', 'true');

    await openDialog(page, extensionId, 'cat21-buy-confirm', buy);
    await expectNoNotice(page);
    // One sentence under the title; what a bid commits sits behind "Why?".
    await expect(page.getByTestId('cat21-confirmation-why')).toHaveCount(0);
    await shoot(page, 'confirm-buy-ohne-hinweis.png');
    await page.getByTestId('cat21-confirmation-why-toggle').click();
    await expect(page.getByTestId('cat21-confirmation-why')).toHaveText(
      'Your funds are committed to this bid now. Nothing moves until the seller accepts, and another buyer could outbid you first.'
    );
    await page.getByTestId('cat21-confirmation-why-toggle').click();
    await expectCostLine(
      page,
      [
        { testId: 'cat21-cost-part-price', label: LEDGER_LABELS.price },
        { testId: 'cat21-cost-part-cat', label: LEDGER_LABELS.newAsset('cat') },
        { testId: 'cat21-cost-part-fee', label: LEDGER_LABELS.networkFee },
      ],
      'Place bid for'
    );
    await shoot(page, 'confirm-buy-kosten-details.png');
    await openPicker(page);
    await shoot(page, 'confirm-buy-picker-offen.png');

    // The bid goes out: the acknowledgement replaces the dialog.
    await approveUntil(page, 'cat21-bid-posted');
    await shoot(page, 'erfolg-buy-gebot-gesendet.png');
  });

  test('an agent intent whose only covering coin carries assets, as the person sees it', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());
    const { fundingAddress } = await signInFresh(page, extensionId, m =>
      onboardingPage.signInExistingUser(m)
    );
    const dirtyOutpoint = await seedRareSatCoin(fundingAddress);
    const rare = await landingRareSatOf(dirtyOutpoint);
    if (rare == null)
      throw new Error(`seeded rare-sat coin ${dirtyOutpoint} has no rare sat at offset 0`);
    const recipient = newRegtestAddress('bech32m');

    // The intent arrives over the agent's bridge in manual mode: the wallet
    // shows the person the same dialog, naming the asset on the coin.
    await openDialog(page, extensionId, 'cat21-mint-confirm', { recipient, feeRate: 5 }, 'mcp-nmh');
    // The rare sat sits on the landing sat and the new cat goes to someone
    // else, so the rare sat leaves the wallet: the SDK's sentence above an
    // unticked box, Approve held until the person ticks it. The notice names
    // only what comes home as change, so nothing on this coin is left for it.
    await expect(page.getByTestId('cat21-mint-landing-message')).toHaveText(
      `The coin paying for this mint carries ${rareSatInSentence(rare)} on the sat the new cat goes onto. Confirm it below to use this coin.`,
      { timeout: 30_000 }
    );
    await expect(page.getByTestId('cat21-funding-notice')).toHaveCount(0);
    await expect(page.getByTestId('cat21-asset-consent-statement')).toHaveText(
      keepNumbersOnOneLine(
        `I know that ${rareSatInSentence(rare)} goes to the recipient (${recipient}), together with the new cat on its sat.`
      )
    );
    const box = page.getByTestId('cat21-asset-consent-checkbox');
    await expect(box).toHaveCount(1);
    await expect(box).not.toBeChecked();
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    // The person sees that an agent asked for this, not their own click.
    await expect(page.getByTestId('cat21-confirmation-requested-by-agent')).toHaveText(
      'Requested by your agent'
    );
    await shoot(page, 'agent-intent-asset-notice.png');
    await box.check();
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
  });

  test('the agent policy with caps and an allowlist, and the intents it refuses', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());
    const { fundingAddress, ordinalsAddress } = await signInFresh(page, extensionId, m =>
      onboardingPage.signInExistingUser(m)
    );
    await fundCleanCoin(fundingAddress, 0.001);
    mine(1);
    await waitEsploraSynced();
    const { buy } = await catsToTradeFrom(ordinalsAddress);
    const allowed = newRegtestAddress('bech32');

    // Caps and an allowlist set through the real policy screen.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'visible' });
    // A bid spends the price, the sats the cat lives on and the fee.
    await page.locator('input[name="maxSpendPerActionSats"]').fill('10000');
    await page.locator('input[name="dailyCapSats"]').fill('50000');
    await page.locator('[name="allowedCounterpartiesRaw"]').fill(allowed);
    await page.getByTestId('cat21-agent-policy-save').click();
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'detached' });

    // Opened again, the screen shows what is set and what the policy checks.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'visible' });
    await expect(page.locator('input[name="maxSpendPerActionSats"]')).toHaveValue('10000');
    await expect(page.locator('input[name="dailyCapSats"]')).toHaveValue('50000');
    await expect(page.locator('[name="allowedCounterpartiesRaw"]')).toHaveValue(allowed);
    await expect(page.getByTestId('cat21-agent-policy-allowlist-note')).toBeVisible();
    // Plain words, and the limits bind the person's own actions too (HARD RULE #12).
    await expect(page.getByTestId('cat21-agent-policy-intro')).toHaveText(
      'Set what AI agents you connect to this wallet may do with your cats without asking you each time: how much they may spend, at what fee rate, with whom, and the lowest price they may sell at. These limits also apply when you mint, send, list or buy cats yourself in this wallet. Turning agent mode off keeps them.'
    );
    // The agent-mode checkbox sits in front of its label, on the same row.
    const box = await page.locator('input[name="enabled"]').boundingBox();
    const label = await page.locator('label[for="enabled"]').boundingBox();
    if (box == null || label == null) throw new Error('agent-mode checkbox or label not laid out');
    expect(box.x + box.width).toBeLessThanOrEqual(label.x);
    expect(Math.abs(box.y + box.height / 2 - (label.y + label.height / 2))).toBeLessThan(
      box.height
    );
    await shoot(page, 'agent-policy-gesetzt.png');

    // A bid over the per-action cap is refused with what to do.
    await openDialog(page, extensionId, 'cat21-buy-confirm', { ...buy, bidSats: 20_000 });
    await page.getByTestId('cat21-confirmation-approve').click();
    await expect(page.getByTestId('cat21-confirmation-error')).toHaveText(
      'This is over your per-action spending limit. Raise it in settings, then start again.',
      { timeout: 30_000 }
    );
    await expectApproveHeld(page);
    await shoot(page, 'policy-abgelehnt-limit.png');

    // A bid under the cap to a seller not on the allowlist is refused too.
    await openDialog(page, extensionId, 'cat21-buy-confirm', { ...buy, bidSats: 1_000 });
    await page.getByTestId('cat21-confirmation-approve').click();
    // The refusal names the address to add, shortened, the full one on hover.
    const refusal = page.getByTestId('cat21-confirmation-error');
    await expect(refusal).toHaveText(
      /^The address bcrt1[0-9a-z]{3}…[0-9a-z]{8} is not on your allowed list\. Add it in settings, then start again\.$/u,
      { timeout: 30_000 }
    );
    const fullAddress = (await refusal.getAttribute('title')) ?? '';
    expect(fullAddress).toMatch(/^bcrt1[0-9a-z]{30,}$/u);
    await expect(refusal).toContainText(`${fullAddress.slice(0, 8)}…${fullAddress.slice(-8)}`);
    await expectApproveHeld(page);
    await shoot(page, 'policy-abgelehnt-allowlist.png');
  });

  test('an ask published to the orderbook', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await installRegtestRoutes(context, newCapture());
    const { fundingAddress, ordinalsAddress } = await signInFresh(page, extensionId, m =>
      onboardingPage.signInExistingUser(m)
    );
    const mintTxid = await mintCatViaRawTx(ordinalsAddress);
    await waitEsploraSynced();
    const catId = await getCatIdAtOutput(mintTxid, 0);
    // The sats the cat's UTXO holds, as the chain has them.
    const catSats = (await getEsploraTx(mintTxid)).vout[0]?.value;
    if (catSats == null) throw new Error('the cat mint has no output 0');

    await openDialog(page, extensionId, 'cat21-create-ask-confirm', {
      catId,
      expectedCatIds: [catId],
      expectedInscriptionIds: [],
      priceSats: PRICE_SATS,
      paymentAddress: fundingAddress,
    });
    await expectProceedsLine(page, PRICE_SATS, 'List for');
    // Details name the price and the cat's own sats, which the sale pays back.
    await expectProceedsDetails(page, PRICE_SATS, catSats);
    await shoot(page, 'confirm-ask-du-bekommst.png');
    await approveUntil(page, 'orderbook-publish-done');
    await shoot(page, 'erfolg-ask-veroeffentlicht.png');
  });
});
