import type { Page } from '@playwright/test';

import { EndOfRequestSelectors } from '../selectors/requests.selectors';
import { SendCryptoAssetSelectors } from '../selectors/send.selectors';

type End = EndOfRequestSelectors | SendCryptoAssetSelectors.ConfirmationDetailsEnd;

/** Scrolls until the end of what has to be seen is in the window, as a person does before approving. */
export function seeToEnd(page: Page, end: End) {
  return page.getByTestId(end).scrollIntoViewIfNeeded();
}
