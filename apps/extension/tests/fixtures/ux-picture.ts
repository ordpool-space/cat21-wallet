import type { Page } from '@playwright/test';
import path from 'node:path';

/**
 * Takes a picture of a page as it is, in the size the spec has set, when
 * `CAT21_UX_CAPTURE_DIR` names a directory for pictures.
 */
export async function takeUxPicture(page: Page, name: string) {
  const directory = process.env.CAT21_UX_CAPTURE_DIR;
  if (!directory) return;
  await page.screenshot({ path: path.join(directory, `${name}.png`), animations: 'disabled' });
}
