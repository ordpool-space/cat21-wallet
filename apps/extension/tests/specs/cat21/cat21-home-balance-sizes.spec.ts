import { type Locator, expect } from '@playwright/test';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { getSwitchAccountSheetAccountNameSelector } from '@tests/selectors/account.selectors';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';

/**
 * How many pixels of the text in `place` are not to be seen: outside the window, or outside
 * a box around it that cuts off what does not fit. Measured on the text as it is painted, so
 * a text made smaller counts at its smaller size, and the area around a row that can be
 * clicked does not count.
 */
async function pixelsNotSeen(place: Locator) {
  return place.evaluate(node => {
    const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let notSeen = 0;
    while (texts.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      const text = range.getBoundingClientRect();
      if (text.width === 0) continue;
      let left = 0;
      let right = document.documentElement.clientWidth;
      for (let box = texts.currentNode.parentElement; box; box = box.parentElement) {
        if (getComputedStyle(box).overflowX === 'visible') continue;
        const edges = box.getBoundingClientRect();
        left = Math.max(left, edges.left);
        right = Math.min(right, edges.right);
      }
      notSeen = Math.max(notSeen, left - text.left, text.right - right);
    }
    return notSeen;
  });
}

/** The whole text of `place` is inside the window, and nothing of it is cut off. */
async function expectWhole(place: Locator, text: string) {
  await expect(place).toContainText(text, requestReady);
  await expect(place).toBeVisible();
  // Edges may stand between two pixels.
  expect(await pixelsNotSeen(place)).toBeLessThan(1);
}

/** The room between two parts of a row, in pixels. */
async function gapBetween(left: Locator, right: Locator) {
  const [first, second] = [await left.boundingBox(), await right.boundingBox()];
  if (!first || !second) throw new Error('A part of the row is not drawn');
  return second.x - first.x - first.width;
}

for (const { name, sats, text } of [
  { name: 'small', sats: 1_234, text: '1 234 sats' },
  { name: 'large', sats: 123_456_789_012, text: '1 234.56789012 BTC' },
]) {
  test(`a ${name} balance stands whole on Home and in the list of accounts`, async ({
    context,
    extensionId,
    homePage,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(120_000);
    await mockPlainSendAccount(context, [paymentCoin('a1', sats)]);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    fs.mkdirSync(dir, { recursive: true });

    const row = page
      .getByTestId(HomePageSelectors.AssetList)
      .getByTestId(CoreAssetSelectors.BtcAsset);
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 760 });
      await expectWhole(page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText), text);
      await expectWhole(page.getByTestId(HomePageSelectors.AvailableBalance), text);
      await expectWhole(row, text);
      await expect(
        page.getByTestId(SharedComponentsSelectors.AccountCardBalanceDollars)
      ).toContainText('$', requestReady);
      await page.screenshot({
        path: path.join(dir, `home-balance-${name}-${width}.png`),
        animations: 'disabled',
      });

      // On a small screen the last thing of the page is there without scrolling.
      await page.setViewportSize({ width, height: 600 });
      await expect(page.getByRole('button', { name: 'Give feedback' })).toBeInViewport({
        ratio: 1,
      });
      await page.screenshot({
        path: path.join(dir, `home-balance-${name}-${width}x600.png`),
        animations: 'disabled',
      });
      await page.setViewportSize({ width, height: 760 });

      await page.getByTestId(SettingsSelectors.SigningAccountCard).click();
      const account = page.getByTestId(
        SettingsSelectors.SwitchAccountItemIndex.replace('[index]', '0')
      );
      // The amount is whole and the tick is there with a gap between them. A long name of an
      // account gives way.
      const amount = account.getByTestId('account-total-balance');
      const accountName = account.getByTestId(getSwitchAccountSheetAccountNameSelector(0));
      const tick = accountName.locator('xpath=following-sibling::*').locator('svg');
      for (const { shownName, picture } of [
        { shownName: 'Account 1', picture: 'accounts-balance' },
        { shownName: 'Account 100', picture: 'accounts-long-name' },
        { shownName: `Account ${'1'.repeat(40)}`, picture: 'accounts-cut-name' },
      ]) {
        await accountName.evaluate((node, value) => {
          node.textContent = value;
        }, shownName);
        await expectWhole(amount, text);
        await expect(tick).toBeInViewport({ ratio: 1 });
        expect(await gapBetween(tick, amount)).toBeGreaterThanOrEqual(8);
        if (picture === 'accounts-cut-name') {
          expect(await accountName.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(
            true
          );
          await expect(accountName).toHaveCSS('text-overflow', 'ellipsis');
        }
        await page.screenshot({
          path: path.join(dir, `${picture}-${name}-${width}.png`),
          animations: 'disabled',
        });
      }
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await waitForOpenRequests(page, []);

    // The send form has the value in dollars beside the available balance.
    await homePage.goToSendFromTransfer();
    await page
      .getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage)
      .getByTestId(CoreAssetSelectors.BtcAsset)
      .click();
    const available = page.getByText('Available balance', { exact: true }).locator('../..');
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 760 });
      await expectWhole(available, text);
      await expect(available).toContainText('($', requestReady);
      const [label, amount] = [available.locator('> div'), available.locator('> span')];
      expect(await gapBetween(label, amount)).toBeGreaterThanOrEqual(8);
      await expect(amount).toHaveCSS('text-align', 'right');
      await page.screenshot({
        path: path.join(dir, `send-form-balance-${name}-${width}.png`),
        animations: 'disabled',
      });
    }
    await waitForOpenRequests(page, []);
  });
}
