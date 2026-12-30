import { type BrowserContext, type Page, expect } from '@playwright/test';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  openSendRequest,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { GlobalPage } from '@tests/page-object-models/global.page';
import { publicTestFingerprint } from '@tests/page-object-models/onboarding.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { LOGS_KEY } from '@shared/storage/appended-lists';
import { walletIdOf } from '@shared/storage/wallet-of-window';

import { followRequests, waitForOpenRequests } from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';

/*
 * The extension goes from one version to the next while windows of it are open. The
 * browser reads the unpacked extension again from its directory, here a copy whose
 * manifest carries the next version. The stored wallet and its id stay, a window of the
 * version before writes nothing over them, and the password opens the wallet.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const extensionPath = mkdtempSync(path.join(tmpdir(), 'cat21-extension-'));
const nextVersion = '99.0.0';
const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

function writeVersion(version: string) {
  const file = path.join(extensionPath, 'manifest.json');
  const manifest: object = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...manifest, version }));
}

function findWorker(context: BrowserContext) {
  return context.serviceWorkers().find(worker => worker.url().startsWith('chrome-extension://'));
}

/** The version that runs and what is stored; null while no service worker answers. */
async function readRunning(context: BrowserContext) {
  try {
    const running = await findWorker(context)?.evaluate(async () => {
      const { 'persist:root': root } = await chrome.storage.local.get('persist:root');
      return {
        version: chrome.runtime.getManifest().version,
        root,
        key: JSON.stringify(root?.softwareKeys ?? null),
      };
    });
    if (!running) return undefined;
    const { root, ...rest } = running;
    return { ...rest, id: walletIdOf(root) };
  } catch {
    // The worker of the version before ends with it; the poll asks the next one.
    return null;
  }
}

/**
 * Opens the page of the extensions with the developer mode on. Without it the browser disables an
 * unpacked extension at its next reload. The page is none of the extension, so it stays open.
 */
async function openExtensionsPage(context: BrowserContext) {
  const extensions = await context.newPage();
  await extensions.goto('chrome://extensions');
  const developerMode = extensions.locator('#devMode');
  if ((await developerMode.getAttribute('aria-pressed')) !== 'true') await developerMode.click();
  return extensions;
}

async function reloadFromExtensionsPage(context: BrowserContext, extensionId: string) {
  const extensions = await openExtensionsPage(context);
  await extensions.locator(`extensions-item[id="${extensionId}"] #dev-reload-button`).click();
}

async function reloadItself(context: BrowserContext) {
  await openExtensionsPage(context);
  await findWorker(context)?.evaluate(() => {
    // After the answer of this step, which the reload would cut off.
    setTimeout(() => chrome.runtime.reload(), 0);
  });
}

/** A window of the version that runs now, unlocked if it asks for the password. */
async function openAndUnlock(context: BrowserContext, extensionId: string) {
  const next = await context.newPage();
  await new GlobalPage(next).routeApiCalls();
  await next.goto(`chrome-extension://${extensionId}/index.html`);
  const home = next.getByTestId(HomePageSelectors.HomePageContainer);
  const password = next.getByTestId(SettingsSelectors.EnterPasswordInput);
  await expect(home.or(password)).toBeVisible();
  if (await password.isVisible()) {
    await password.fill(TEST_PASSWORD);
    await next.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
  }
  // The password is turned into a key first. A busy machine takes longer for it than the
  // usual five seconds.
  await expect(home).toBeVisible({ timeout: 60_000 });
  return next;
}

async function runNextVersion(context: BrowserContext, reload: () => Promise<void>) {
  writeVersion(nextVersion);
  await reload();
  await expect
    .poll(async () => (await readRunning(context))?.version, { timeout: 30_000 })
    .toBe(nextVersion);
}

/** The lines of the log as "Copy diagnostics to clipboard" in the menu hands them out. */
async function copyDiagnostics(page: Page) {
  await page.bringToFront();
  await page.getByTestId(SettingsSelectors.SettingsMenuBtn).click();
  // The item shows while the key is held. Told to the page alone: a key that is really held
  // goes to the menu of the browser's window as well, and a click waits for good then.
  const body = page.locator('body');
  await body.dispatchEvent('keydown', { key: 'Alt', altKey: true });
  await page.getByText('Copy diagnostics to clipboard').click({ timeout: 15_000 });
  await body.dispatchEvent('keyup', { key: 'Alt', altKey: false });
  await expect(page.getByText('Copied to clipboard')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  return z
    .array(z.tuple([z.iso.datetime(), z.string(), z.string(), z.record(z.string(), z.unknown())]))
    .parse(JSON.parse(copied));
}

test.describe('the next version of the extension', () => {
  test.use({ extensionPath });
  test.beforeEach(() =>
    cpSync(path.join(here, '../../../dist'), extensionPath, { recursive: true })
  );
  test.afterAll(() => rmSync(extensionPath, { recursive: true, force: true }));

  for (const [name, reload] of [
    ['that it loads itself', reloadItself],
    ['that a person loads on the page of the extensions', reloadFromExtensionsPage],
  ] as const) {
    test(`${name} has the wallet of the one before`, async ({
      context,
      extensionId,
      globalPage,
      onboardingPage,
      page,
    }) => {
      test.slow();
      followRequests(context);
      await globalPage.setupAndUseApiCalls(extensionId);
      await onboardingPage.signInWithPublicTestWallet(extensionId);
      const before = await readRunning(context);
      expect(before?.id).toEqual(expect.any(String));

      await waitForOpenRequests(page, []);
      await runNextVersion(context, () => reload(context, extensionId));
      // The window of the version before is closed by the browser, or it can write nothing.
      if (!page.isClosed()) {
        await page
          .evaluate(name => window.debug.setHighestAccountIndex(name, 9), publicTestFingerprint)
          .catch(() => undefined);
      }

      await openAndUnlock(context, extensionId);
      expect(await readRunning(context)).toEqual({ ...before, version: nextVersion });
    });
  }

  /*
   * The log is copied out of the wallet and handed to others. A version before stored the words
   * of a server and what a call passed; its lines go at the update, and the ones after it name
   * no address, no amount and no transaction.
   */
  test('hands out a log without addresses, amounts and transactions', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(240_000);
    const coin = paymentCoin('a1', 100_000);
    const amountSats = 70_123;
    await mockPlainSendAccount(context, [coin]);
    // The server names the payment in its answer, as nodes do.
    await context.route('**/api/tx', route =>
      route.fulfill({
        status: 502,
        body: `no answer for ${coin.txid}: ${amountSats} sats to ${RECIPIENT}`,
      })
    );
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    const old = 'a line of the version before';
    await page.evaluate(
      ([key, message, address, txid]) =>
        chrome.storage.local.set({
          [key]: [[new Date().toISOString(), 'error', message, { address, txid, value: 100_000 }]],
        }),
      [LOGS_KEY, old, PAYMENT_ADDRESS, coin.txid]
    );
    const before = await copyDiagnostics(page);
    expect(before.map(([, , message]) => message)).toContain(old);

    await waitForOpenRequests(page, []);
    await runNextVersion(context, () => reloadItself(context));
    const next = await openAndUnlock(context, extensionId);

    const site = await context.newPage();
    const request = await openSendRequest(context, site, amountSats);
    await request.seeToEnd();
    await request.approve.click();
    expect(await request.answer).toMatchObject({ error: expect.anything() });

    const lines = await copyDiagnostics(next);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, 'copied-log.json'), JSON.stringify(lines, null, 2));
    expect(lines.map(([, , message]) => message)).not.toContain(old);
    expect(lines).toContainEqual([
      expect.any(String),
      'info',
      'Received RPC request',
      { method: 'sendTransfer' },
    ]);
    expect(lines).toContainEqual([
      expect.any(String),
      'error',
      'Error broadcasting tx',
      expect.objectContaining({ kind: expect.any(String) }),
    ]);
    // Beside the time of a line and the places in the code, no long number and no long word.
    const said = lines.map(([, level, message, { stack: _stack, ...details }]) =>
      JSON.stringify([level, message, details])
    );
    for (const line of said) {
      expect(line).not.toMatch(/\d{4}|[0-9a-f]{16}|bc1/iu);
    }
  });
});
