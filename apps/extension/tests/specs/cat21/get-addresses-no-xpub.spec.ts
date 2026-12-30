import { type BrowserContext, type Page, expect } from '@playwright/test';
import { openTestSite } from '@tests/fixtures/test-site';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test } from '../../fixtures/fixtures';

/**
 * What a site receives when the user approves its `getAddresses`: each
 * address with its public key and derivation path, which a site needs to build
 * a PSBT, and no extended public key. A descriptor carrying the account's xpub
 * would let the site derive every address of the account and follow its whole
 * history, so the wallet sends the descriptor empty (WBIP003: the user SHOULD
 * control whether keys leave the wallet; deliberate deviation in
 * INTEGRATION-ORDPOOL-SDK.md).
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

function requestAddresses(page: Page): Promise<unknown> {
  return page.evaluate(`window.Cat21Provider.request('getAddresses')`);
}

async function approve(context: BrowserContext) {
  const popup = await context.waitForEvent('page');
  const button = popup.getByTestId('get-addresses-approve-button');
  await expect(button).toBeVisible();
  // The site tile is drawn in the wallet: the requester's first letter.
  await expect(popup.getByTestId('requester-initial')).toHaveText('L');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await popup.screenshot({ path: path.join(OUT_DIR, 'connect-no-favicon.png') });
  await button.click();
}

test('getAddresses answers with the two bitcoin addresses and nothing else', async ({
  page,
  context,
  extensionId,
  onboardingPage,
}) => {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openTestSite(page);

  const answer = requestAddresses(page);
  await approve(context);

  const result = await answer;
  expect(result).toEqual({
    id: expect.any(String),
    jsonrpc: '2.0',
    result: {
      addresses: [
        {
          symbol: 'BTC',
          type: 'p2wpkh',
          address: 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq',
          publicKey: '030347be500a8b2707a00e7576c0c527a247cddc6e8363ee51147b8e43b590baa9',
          derivationPath: "m/84'/0'/0'/0/0",
          descriptor: '',
        },
        {
          symbol: 'BTC',
          type: 'p2tr',
          address: 'bc1putuzj9lyfcm8fef9jpy85nmh33cxuq9u6wyuk536t9kemdk37yjqmkc0pg',
          publicKey: '0347b913aed4ee088b6fea3e9537836a1c8f1b72111cf010af5589d93f3a433f02',
          tweakedPublicKey: '47b913aed4ee088b6fea3e9537836a1c8f1b72111cf010af5589d93f3a433f02',
          derivationPath: "m/86'/0'/0'/0/0",
          descriptor: '',
        },
      ],
    },
  });
  // The account's extended public keys, as the wallet derives them for the
  // test account: neither may appear anywhere in the answer.
  const text = JSON.stringify(result);
  expect(text).not.toContain(
    'xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8'
  );
  expect(text).not.toContain(
    'xpub6C4MQD2bVDTfdnVe5AYKB6gE7BE4yQeKBRgukQ4Hi3phDB5fCYKEAdViQ2n7kZQ1t728QV4wKGgiR5qGigjNNrm5DCGWYUZDRVNWYb8ZWGK'
  );
});
