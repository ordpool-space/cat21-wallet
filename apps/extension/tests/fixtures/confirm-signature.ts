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

/** Ticks the box of a fee that could not be checked, and presses Confirm. */
export async function confirmWithoutCheckedFee(popup: Page) {
  const box = popup.getByRole('checkbox', {
    name: 'I confirm although the fee could not be checked.',
  });
  await expect(box).not.toBeChecked(requestReady);
  await expect(popup.getByTestId('sign-psbt-confirm-button')).toBeDisabled();
  await box.check();
  await confirmSignature(popup);
}

/** Presses Confirm of a signPsbt request once its end was in view, as a person has to. */
export async function confirmSignature(popup: Page) {
  await readToEnd(popup);
  await popup.getByTestId('sign-psbt-confirm-button').click();
}
