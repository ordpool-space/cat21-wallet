import { type Page, expect } from '@playwright/test';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';

import { requestReady } from './request-ready';

function scrollToEnd(popup: Page) {
  return popup
    .getByRole('region', { name: 'Transaction' })
    .evaluate(region => region.scrollTo({ top: region.scrollHeight }));
}

/** Scrolls the dialog of a signPsbt request to its end, until Confirm is free. */
export async function readToEnd(popup: Page) {
  const confirm = popup.getByTestId('sign-psbt-confirm-button');
  await expect
    .poll(async () => {
      // The dialog grows as it is read, and what is still read counts as not seen.
      await scrollToEnd(popup);
      return confirm.isEnabled();
    }, requestReady)
    .toBe(true);
}

async function tickAndConfirm(popup: Page, name: string) {
  const box = popup.getByRole('checkbox', { name });
  await expect(box).not.toBeChecked(requestReady);
  await expect(popup.getByTestId('sign-psbt-confirm-button')).toBeDisabled();
  await box.check();
  await confirmSignature(popup);
}

/** Ticks the box of a fee that could not be checked, and presses Confirm. */
export async function confirmWithoutCheckedFee(popup: Page) {
  await tickAndConfirm(popup, 'I confirm although the fee could not be checked.');
}

/** Ticks the box of a very high fee, and presses Confirm. */
export async function confirmVeryHighFee(popup: Page) {
  await tickAndConfirm(popup, 'I want to pay this fee.');
}

/** The part with what leaves with each coin. The boxes for the fee are not in it. */
function leavingAssets(popup: Page) {
  return popup.getByTestId(SendCryptoAssetSelectors.PsbtCanChange);
}

/**
 * Ticks the one box for what leaves with a coin, whose statement is `statement`, and goes on
 * with `confirm`, which presses Confirm.
 */
export async function confirmWithAssetTick(
  popup: Page,
  statement: RegExp,
  confirm: (popup: Page) => Promise<void> = confirmSignature
) {
  const box = leavingAssets(popup).getByTestId('cat21-asset-consent-checkbox');
  await expect(box).toHaveCount(1, requestReady);
  await expect(leavingAssets(popup).getByTestId('cat21-asset-consent-statement')).toHaveText(
    statement
  );
  await expect(box).not.toBeChecked();
  await expect(popup.getByTestId('sign-psbt-confirm-button')).toBeDisabled();
  await box.check();
  await confirm(popup);
}

/**
 * Ticks each box for what leaves with a coin; there is one at least. The boxes
 * are complete once the coins were read and the end of the request was in view.
 */
export async function tickEveryAsset(popup: Page) {
  const waitsFor = popup.getByTestId(SendCryptoAssetSelectors.PsbtToRead);
  await expect
    .poll(async () => {
      await scrollToEnd(popup);
      return (await waitsFor.allTextContents()).join();
    }, requestReady)
    .toMatch(/^Tick (?:the|every) box above before you confirm\.$/u);
  for (const box of await leavingAssets(popup).getByTestId('cat21-asset-consent-checkbox').all()) {
    await expect(box).not.toBeChecked();
    await box.check();
  }
}

/** Presses Confirm of a signPsbt request once its end was in view, as a person has to. */
export async function confirmSignature(popup: Page) {
  await readToEnd(popup);
  await popup.getByTestId('sign-psbt-confirm-button').click();
}
