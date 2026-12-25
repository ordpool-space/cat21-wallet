import type { Page } from '@playwright/test';

import { walletIdOf } from '@shared/storage/wallet-of-window';

/** What the wallet calls the one that is stored now, read in a page of the extension. */
export async function storedWalletId(page: Page) {
  const root: unknown = await page.evaluate(async () => {
    const { 'persist:root': stored } = await chrome.storage.local.get('persist:root');
    return stored;
  });
  return walletIdOf(root);
}
