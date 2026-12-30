import type { BrowserContext, Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { connectSite } from '../fixtures/connected-site';
import { test } from '../fixtures/fixtures';

/**
 * A tool that takes pictures, not a test: no workflow runs it, and a run says
 * nothing about what these windows show or sign.
 *
 * It opens the approval windows the wallet has from Leather, connect
 * (getAddresses), sign a message and sign a PSBT, takes a picture of each and
 * closes it without an answer. It uses the default Playwright config, whose
 * test site on port 3000 sends the requests.
 *
 * Run, once a run on this machine was agreed on:
 *   BROWSER_RUN_RELEASED=1 \
 *   CAT21_UX_CAPTURE_DIR=/path/to/pictures \
 *   PW_CHROMIUM_EXE="~/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
 *     pnpm --filter @leather.io/extension exec playwright test \
 *       tests/picture-tools
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../playwright-report/ux-capture');

// A real unsigned PSBT with two inputs and one output, from the sign-psbt
// integration spec — enough for the generic signer to render inputs/outputs/fee.
const UNSIGNED_PSBT_HEX =
  '70736274ff01007b02000000025f9f604745537f28f9ea6a963c35355dd60696a52d909c528b0212a062dc65290100000000fffffffffe690823a3d0fec1513ac8f40e3a3672208a08919fff13763ae01a38ef368d2f0100000000ffffffff01e803000000000000160014a8113965cee4d5ffa2d9996a204866a58200131d000000000001011fc512000000000000160014a8113965cee4d5ffa2d9996a204866a58200131d0001011f7feff10000000000160014a8113965cee4d5ffa2d9996a204866a58200131d0000';

async function shootPopup(popup: Page, name: string) {
  await popup.waitForLoadState('domcontentloaded');
  await popup.setViewportSize({ width: 420, height: 860 });
  // Give the request UI a settle beat: wait for any button to be present so we
  // do not shoot a blank frame while the popup mounts.
  await popup.locator('button').first().waitFor({ state: 'visible' });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await popup.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
}

test.describe('Pictures of the approval windows from Leather', () => {
  test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
  });

  /**
   * Fire a provider RPC and HOLD its promise. The dapp-side promise blocks
   * until the user acts; we settle it (via the popup close below) so it does
   * not reject at teardown as an unhandled "target page closed". Returns the
   * held promise so the caller can await it after closing the popup.
   */
  function fireRpc(page: Page, method: string, params?: unknown): Promise<unknown> {
    return page.evaluate(
      ([m, p]) => (window as any).LeatherProvider?.request(m, p).catch(() => undefined),
      [method, params] as const
    );
  }

  async function interceptPopup(context: BrowserContext): Promise<Page> {
    return context.waitForEvent('page');
  }

  test('connect / permission request (getAddresses)', async ({ page, context }) => {
    await page.goto('localhost:3000');
    const rpc = fireRpc(page, 'getAddresses');
    const popup = await interceptPopup(context);
    await popup.getByTestId('get-addresses-approve-button').waitFor({ state: 'visible' });
    await shootPopup(popup, 'inherited-connect-popup-390');
    await popup.close();
    await rpc.catch(() => undefined);
  });

  test('sign-message prompt', async ({ page, context }) => {
    await connectSite(context);
    await page.goto('localhost:3000');
    const rpc = fireRpc(page, 'signMessage', {
      message: 'Verify you own this address',
      paymentType: 'p2wpkh',
    });
    const popup = await interceptPopup(context);
    // The message-signing popup's approve action reads "Sign".
    await popup.getByRole('button', { name: 'Sign' }).waitFor({ state: 'visible' });
    await shootPopup(popup, 'inherited-sign-message-popup-390');
    await popup.close();
    await rpc.catch(() => undefined);
  });

  test('generic sign-PSBT confirmation (stock Leather)', async ({ page, context }) => {
    await connectSite(context);
    await page.goto('localhost:3000');
    const rpc = fireRpc(page, 'signPsbt', { hex: UNSIGNED_PSBT_HEX });
    const popup = await interceptPopup(context);
    await popup.getByRole('button', { name: 'Confirm' }).waitFor({ state: 'visible' });
    await shootPopup(popup, 'inherited-sign-psbt-popup-390');
    await popup.close();
    await rpc.catch(() => undefined);
  });
});
