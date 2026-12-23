import type { Locator, Page } from '@playwright/test';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

/** Sats as the screens write them, for example `0.00099500 BTC`. */
export function shownBtc(sats: number) {
  return `${(sats / 1e8).toFixed(8)} BTC`;
}

/** The text of an element, every run of spaces and line breaks as one space. */
export async function textOf(locator: Locator) {
  return (await locator.innerText()).replace(/\s+/g, ' ').trim();
}

/** What a screen says about change that is part of the fee. */
export function droppedChangeLine(sats: number) {
  if (sats === 0) return null;
  const unit = sats === 1 ? 'sat' : 'sats';
  return `This includes ${sats} ${unit} of change that is too small to send back to you.`;
}

async function shownDroppedChange(page: Page) {
  const line = page.getByTestId(SendCryptoAssetSelectors.DroppedChange);
  return (await line.count()) === 0 ? null : textOf(line);
}

/** The values of the review page, each read on its own. */
export async function readReview(page: Page) {
  function valueOf(row: SendCryptoAssetSelectors) {
    return textOf(page.getByTestId(row).getByTestId(SharedComponentsSelectors.InfoCardRowValue));
  }
  return {
    sending: await valueOf(SendCryptoAssetSelectors.ConfirmationDetailsSending),
    fee: await valueOf(SendCryptoAssetSelectors.ConfirmationDetailsFee),
    totalSpend: await valueOf(SendCryptoAssetSelectors.ConfirmationDetailsTotalSpend),
    chosenRate: await textOf(
      page.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsChosenRate)
    ),
    droppedChange: await shownDroppedChange(page),
  };
}

/** The values of a `sendTransfer` request's window, each read on its own; its total is in dollars. */
export async function readSendRequest(popup: Page) {
  return {
    sending: await textOf(popup.getByTestId(SendCryptoAssetSelectors.SendRequestAmount)),
    fee: await textOf(popup.getByTestId(SharedComponentsSelectors.FeeRateItemAmount)),
    chosenRate: await textOf(popup.getByTestId(SharedComponentsSelectors.FeeRateItemRate)),
    droppedChange: await shownDroppedChange(popup),
  };
}

/** The fee beside "Approve" while a request has to be approved again. */
export async function readChangedFee(popup: Page) {
  return {
    fee: await textOf(popup.getByTestId(SendCryptoAssetSelectors.ChangedFeeAmount)),
    chosenRate: await textOf(popup.getByTestId(SendCryptoAssetSelectors.ChangedFeeRate)),
  };
}

/** The fee of an option on the fee page, the last part of `$1.23 | 3.01 sats/vB | 0.00000424 BTC`. */
export async function feeOfOption(option: Locator) {
  const value = await textOf(option.getByTestId(SharedComponentsSelectors.FeesListItemFeeValue));
  return value.split(' | ').at(-1);
}
