import { type BrowserContext, expect } from '@playwright/test';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { GlobalPage } from '@tests/page-object-models/global.page';
import { publicTestFingerprint } from '@tests/page-object-models/onboarding.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

      writeVersion(nextVersion);
      await waitForOpenRequests(page, []);
      await reload(context, extensionId);
      await expect
        .poll(async () => (await readRunning(context))?.version, { timeout: 30_000 })
        .toBe(nextVersion);
      // The window of the version before is closed by the browser, or it can write nothing.
      if (!page.isClosed()) {
        await page
          .evaluate(name => window.debug.setHighestAccountIndex(name, 9), publicTestFingerprint)
          .catch(() => undefined);
      }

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
      expect(await readRunning(context)).toEqual({ ...before, version: nextVersion });
    });
  }
});
