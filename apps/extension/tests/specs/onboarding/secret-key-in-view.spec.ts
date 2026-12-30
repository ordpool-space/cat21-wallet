import { type Page, expect } from '@playwright/test';
import { takeUxPicture } from '@tests/fixtures/ux-picture';
import { expectWholeAndUncovered, isWholeAndUncovered } from '@tests/fixtures/whole-and-uncovered';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { RouteUrls } from '@shared/route-urls';

import { test } from '../../fixtures/fixtures';

/** A BIP39 reference vector, public. */
const storedWords = `${'abandon '.repeat(23)}art`;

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
function backupButton(page: Page) {
  return page.getByTestId(OnboardingSelectors.BackUpSecretKeyBtn);
}
const sentence = 'Scroll down to see all words.';
async function expectWaiting(page: Page) {
  await expectWholeAndUncovered(page.getByRole('status').getByText(sentence, { exact: true }));
  await expect(backupButton(page)).toBeDisabled();
  await expect(backupButton(page)).toHaveAccessibleDescription(sentence);
}
async function expectFree(page: Page) {
  await expect(backupButton(page)).toBeEnabled();
  await expect(page.getByText(sentence)).toHaveCount(0);
}
/** Off as on a page that has just opened: it says nothing about words that are hidden. */
async function expectOff(page: Page) {
  await expect(backupButton(page)).toBeDisabled();
  await expect(page.getByText(sentence)).toHaveCount(0);
}
/** Turns the wheel until a person can read the last word. The button is not free before that. */
async function scrollToLastWord(page: Page, count: number) {
  await words(page).first().hover();
  let now = await readable(page);
  while (!now.includes(count)) {
    const before = now;
    await page.mouse.wheel(0, 100);
    await expect.poll(() => readable(page)).not.toEqual(before);
    const isFree = await backupButton(page).isEnabled();
    now = await readable(page);
    if (isFree) expect(now).toContain(count);
  }
}
/** The key works after the call has come back: the page is waited for, or it moves later on. */
async function goToEndOfPage(page: Page) {
  await page.keyboard.press('End');
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY
      )
    )
    .toBeLessThan(1);
}
function scrollBackToLastWord(page: Page) {
  return words(page)
    .last()
    .evaluate(element => element.scrollIntoView({ block: 'center' }));
}
function showButton(page: Page) {
  return page.getByTestId(SettingsSelectors.ShowSecretKeyBtn);
}
function showOrHide(page: Page) {
  return showButton(page).click();
}

async function openNew(page: Page) {
  // Whatever settings a new wallet starts with, the monitor opens no WebSocket in this test.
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
  { name: 'the stored Secret Key', picture: 'stored', isStored: true, open: openStored, count: 24 },
];

for (const { name, picture, isStored, open, count } of pages) {
  test.describe(`"I've backed it up" waits for the last word: ${name}`, () => {
    test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
      test.slow();
      await globalPage.setupAndUseApiCalls(extensionId);
      if (isStored) await onboardingPage.signInExistingUser(storedWords);
    });

    for (const width of [390, 360]) {
      test(`in a window of ${width} by 600`, async ({ page }) => {
        await page.setViewportSize({ width, height: 600 });
        await open(page);
        await expect(words(page)).toHaveCount(count);
        await expectOff(page);
        // Hidden words that go by do not count.
        await page.keyboard.press('End');
        await expectWholeAndUncovered(words(page).last());
        await expectOff(page);

        await showOrHide(page);
        await expectWaiting(page);
        await takeUxPicture(page, `secret-key-${picture}-waits-${width}x600`);
        await scrollToLastWord(page, count);
        // The last pixels below it.
        await page.keyboard.press('End');
        await expectFree(page);
        await takeUxPicture(page, `secret-key-${picture}-free-${width}x600`);

        // Seen words stay seen.
        await showOrHide(page);
        await expect(showButton(page)).toHaveText('Show key');
        await expectFree(page);
        await showOrHide(page);
        await expect(showButton(page)).toHaveText('Hide key');
        await expectFree(page);
      });
    }

    test('and the keyboard alone leads there and on', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 600 });
      await open(page);
      await showButton(page).focus();
      await page.keyboard.press('Enter');
      await expect(showButton(page)).toHaveText('Hide key');
      await expectWaiting(page);
      await page.keyboard.press('End');
      await expectFree(page);
      await expect(showButton(page)).toBeFocused();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(backupButton(page)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(backupButton(page)).toHaveCount(0);
    });

    test('and a last word that is brought into view stands above the buttons', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 600 });
      await open(page);
      await showOrHide(page);
      await expectWaiting(page);
      // The least a browser scrolls for the text itself, as for a reader that goes from word to word.
      await page
        .getByTestId(OnboardingSelectors.SecretKey)
        .last()
        .evaluate(element => element.scrollIntoView({ block: 'nearest' }));
      await expectWholeAndUncovered(words(page).last());
      await expectFree(page);
    });

    test('and nobody is stuck in a window that becomes very low', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 600 });
      await open(page);
      await showOrHide(page);
      await expectWaiting(page);
      await page.setViewportSize({ width: 390, height: 200 });
      // The buttons stand after the words now, which makes the page longer.
      await expect(page.locator('footer')).toHaveCSS('position', 'static');
      await goToEndOfPage(page);
      await expectWholeAndUncovered(backupButton(page));
      await scrollBackToLastWord(page);
      await expectFree(page);
      await goToEndOfPage(page);
      await expectWholeAndUncovered(backupButton(page));
      await takeUxPicture(page, `secret-key-${picture}-free-390x200`);
      await backupButton(page).click();
      await expect(backupButton(page)).toHaveCount(0);
    });

    test('and it is free at once in a window that becomes wide enough for all words', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 600 });
      await open(page);
      await showOrHide(page);
      await expectWaiting(page);
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect.poll(() => readable(page)).toEqual(numbers(1, count));
      await expectFree(page);
    });

    test('but not in a window that shows all words at once', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await open(page);
      await expect.poll(() => readable(page)).toEqual(numbers(1, count));
      await expectOff(page);
      await showOrHide(page);
      await expectFree(page);
      await takeUxPicture(page, `secret-key-${picture}-free-1280x800`);
    });
  });

  test.describe(`"Show key" brings the words into view: ${name}`, () => {
    test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
      test.slow();
      await globalPage.setupAndUseApiCalls(extensionId);
      // The stored words are the public ones of the tests. The new Secret Key is a fresh random one
      // of a wallet that is never funded. So both may be in a picture or a trace.
      if (isStored) await onboardingPage.signInExistingUser(storedWords);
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
            storedWords.split(' ')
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
