import type { Page } from '@playwright/test';

import { EndOfRequestSelectors } from '../selectors/requests.selectors';
import { SendCryptoAssetSelectors } from '../selectors/send.selectors';

type End = EndOfRequestSelectors | SendCryptoAssetSelectors.ConfirmationDetailsEnd;

/** Scrolls until the end of what has to be seen is in the window, as a person does before approving. */
export function seeToEnd(page: Page, end: End) {
  // A footer can lie over the lower edge of the window, so the end goes to its middle.
  return page.getByTestId(end).evaluate(mark => mark.scrollIntoView({ block: 'center' }));
}
