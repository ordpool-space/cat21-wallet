import { type Page, expect } from '@playwright/test';

import { requestReady } from './request-ready';

/** Scrolls the dialog of a signPsbt request to its end, until Confirm is free. */
export async function readToEnd(popup: Page) {
  const confirm = popup.getByTestId('sign-psbt-confirm-button');
  await expect
    .poll(async () => {
      // The dialog grows as it is read, and what is still read counts as not seen.
      await popup
        .getByRole('region', { name: 'Transaction' })
        .evaluate(region => region.scrollTo({ top: region.scrollHeight }));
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

/** Presses Confirm of a signPsbt request once its end was in view, as a person has to. */
export async function confirmSignature(popup: Page) {
  await readToEnd(popup);
  await popup.getByTestId('sign-psbt-confirm-button').click();
}
