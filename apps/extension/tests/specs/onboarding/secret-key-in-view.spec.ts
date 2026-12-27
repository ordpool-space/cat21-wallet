import { type Page, expect } from '@playwright/test';
import { takeUxPicture } from '@tests/fixtures/ux-picture';
import { expectWholeAndUncovered, isWholeAndUncovered } from '@tests/fixtures/whole-and-uncovered';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { TEST_ACCOUNT_SECRET_KEY } from '@tests/page-object-models/onboarding.page';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { RouteUrls } from '@shared/route-urls';

import { test } from '../../fixtures/fixtures';

function words(page: Page) {
  // The box of a word, with its number.
  return page.getByTestId(OnboardingSelectors.SecretKey).locator('..');
}
/** The numbers of the words a person can read now, above the buttons. */
async function readable(page: Page) {
  const areReadable = await Promise.all((await words(page).all()).map(isWholeAndUncovered));
  return areReadable.flatMap((isReadable, index) => (isReadable ? [index + 1] : []));
}
/** How many boxes hold a word, and no asterisks. A count, so that no word is in a message. */
function countWordsShown(page: Page) {
  return page
    .getByTestId(OnboardingSelectors.SecretKey)
    .evaluateAll(boxes => boxes.filter(box => /^[a-z]+$/u.test(box.textContent ?? '')).length);
}
function numbers(first: number, last: number) {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}
function placeOf(page: Page, number: number) {
  return words(page)
    .nth(number - 1)
    .evaluate(element => element.getBoundingClientRect().top);
}
function showButton(page: Page) {
  return page.getByTestId(SettingsSelectors.ShowSecretKeyBtn);
}
function showOrHide(page: Page) {
  return showButton(page).click();
}

async function openNew(page: Page) {
  // A new wallet starts with the default settings, and with notifications on.
  await page.evaluate(() => window.debug.keepNotificationsOff());
  await page.getByTestId(OnboardingSelectors.SignUpBtn).click();
  await page.waitForURL(`**${RouteUrls.BackUpSecretKey}`);
}
async function openStored(page: Page) {
  await page.evaluate(route => {
    window.location.hash = `#${route}`;
  }, RouteUrls.ViewSecretKey);
  await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
  await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
  // The key is stretched from the password first. That can last longer than an expectation waits.
  await showButton(page).waitFor();
}

const pages = [
  { name: 'a new Secret Key', picture: 'new', isStored: false, open: openNew, count: 24 },
  { name: 'the stored Secret Key', picture: 'stored', isStored: true, open: openStored, count: 12 },
];

for (const { name, picture, isStored, open, count } of pages) {
  test.describe(`"Show key" brings the words into view: ${name}`, () => {
    test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
      test.slow();
      await globalPage.setupAndUseApiCalls(extensionId);
      // The stored words are the public ones of the tests. The new Secret Key is a fresh random one
      // of a wallet that is never funded. So both may be in a picture or a trace.
      if (isStored) await onboardingPage.signInExistingUser();
    });

    for (const width of [390, 360]) {
      test(`in a window of ${width} by 600`, async ({ page }) => {
        await page.setViewportSize({ width, height: 600 });
        await open(page);
        await expect(words(page)).toHaveCount(count);
        await expect(showButton(page)).toHaveText('Show key');
        expect(await countWordsShown(page)).toBe(0);
        // On the page of the new one the words start below the window or behind the buttons. The text
        // above the stored one is shorter, so its first words may be readable.
        const before = await readable(page);
        expect(before.length).toBeLessThan(8);
        if (!isStored) expect(before).not.toContain(1);
        await takeUxPicture(page, `secret-key-${picture}-hidden-${width}x600`);

        await showOrHide(page);
        await expect(showButton(page)).toHaveText('Hide key');
        expect(await countWordsShown(page)).toBe(count);
        if (isStored) {
          await expect(page.getByTestId(OnboardingSelectors.SecretKey)).toHaveText(
            TEST_ACCOUNT_SECRET_KEY.split(' ')
          );
        }
        await expectWholeAndUncovered(words(page).first());
        await takeUxPicture(page, `secret-key-${picture}-shown-${width}x600`);
        // The ninth is cut by the buttons, so the page shows that there are more.
        expect(await readable(page)).toEqual(numbers(1, 8));

        // A person reaches every other word by scrolling, the last one too.
        const read = new Set(numbers(1, 8));
        await words(page).first().hover();
        while (read.size < count) {
          const now = await readable(page);
          await page.mouse.wheel(0, 250);
          await expect.poll(() => readable(page)).not.toEqual(now);
          for (const number of await readable(page)) read.add(number);
        }
        expect([...read].sort((a, b) => a - b)).toEqual(numbers(1, count));
        await page.keyboard.press('End');
        await expectWholeAndUncovered(words(page).last());
        await takeUxPicture(page, `secret-key-${picture}-end-${width}x600`);
      });
    }

    test('and neither "Hide key" nor "Copy" moves the page', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 600 });
      await open(page);
      await showOrHide(page);
      // The page of the stored one asks for the lock first, and scrolls to the words after it.
      await expect(showButton(page)).toHaveText('Hide key');
      await words(page)
        .nth(3)
        .evaluate(element => element.scrollIntoView({ block: 'start' }));
      const before = await placeOf(page, 4);
      expect(before).toBeCloseTo(0, 0);
      await showOrHide(page);
      await expect(showButton(page)).toHaveText('Show key');
      expect(await placeOf(page, 4)).toBe(before);
      const copy = page.getByTestId(SettingsSelectors.CopyKeyToClipboardBtn);
      await copy.click();
      await expect(copy).toHaveText('Copied!');
      expect(await placeOf(page, 4)).toBe(before);
    });

    test('and a wide window stays as it is', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await open(page);
      await expect.poll(() => readable(page)).toEqual(numbers(1, count));
      const before = await placeOf(page, 1);
      await showOrHide(page);
      await expect(showButton(page)).toHaveText('Hide key');
      expect(await placeOf(page, 1)).toBe(before);
      expect(await readable(page)).toEqual(numbers(1, count));
    });
  });
}
