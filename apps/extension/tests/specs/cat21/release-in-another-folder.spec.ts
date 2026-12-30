import { type BrowserContext, expect } from '@playwright/test';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { generateKeyPairSync } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { extensionIdOf } from '../../../scripts/release-identity.js';
import { test } from '../../fixtures/fixtures';

/*
 * A release is a ZIP, and the next one may be unpacked in another folder. The browser takes the id
 * of the extension from the key in its manifest, so both folders are the same wallet. Without a
 * key each folder is an extension of its own, and the second one opens without the wallet: that
 * is why a release has a key. The key here is made for this run alone.
 */
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../dist');
const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ownKey = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

function newFolder(name: string) {
  return mkdtempSync(path.join(tmpdir(), `cat21-${name}-`));
}

function unpack(folder: string, key: string | undefined) {
  cpSync(dist, folder, { recursive: true });
  const file = path.join(folder, 'manifest.json');
  const { key: _key, ...manifest } = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify(key === undefined ? manifest : { ...manifest, key }));
}

async function openWallet(context: BrowserContext, extensionId: string) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  return page;
}

for (const [name, key] of [
  ['with a key', ownKey],
  ['without a key', undefined],
] as const) {
  test.describe.serial(`the wallet unpacked in another folder, ${name}`, () => {
    test.setTimeout(120_000);
    const profilePath = newFolder('kept-profile');
    const first = newFolder('first');
    const second = newFolder('second');
    let idOfFirst = '';

    test.beforeAll(() => [first, second].forEach(folder => unpack(folder, key)));
    test.afterAll(() =>
      [profilePath, first, second].forEach(folder => rmSync(folder, { recursive: true }))
    );

    test.describe('the first folder', () => {
      test.use({ profilePath, extensionPath: first });
      test('stores a wallet', async ({ extensionId, globalPage, onboardingPage }) => {
        await globalPage.setupAndUseApiCalls(extensionId);
        await onboardingPage.signInWithTestAccount(extensionId);
        idOfFirst = extensionId;
        if (key !== undefined) expect(extensionId).toBe(extensionIdOf(key));
      });
    });

    test.describe('the second folder', () => {
      test.use({ profilePath, extensionPath: second });
      test(
        key === undefined ? 'has no wallet' : 'has the same wallet',
        async ({ context, extensionId, globalPage }) => {
          await globalPage.setupAndUseApiCalls(extensionId);
          const page = await openWallet(context, extensionId);
          if (key === undefined) {
            expect(extensionId).not.toBe(idOfFirst);
            await expect(page.getByTestId(OnboardingSelectors.SignUpBtn)).toBeVisible();
            return;
          }
          expect(extensionId).toBe(idOfFirst);
          await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
          await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
          // The password is turned into a key first, which takes a busy machine longer.
          await expect(page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible({
            timeout: 60_000,
          });
        }
      );
    });
  });
}
