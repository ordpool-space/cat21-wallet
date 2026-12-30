import { type Locator, expect } from '@playwright/test';
import { mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { RouteUrls } from '@shared/route-urls';

import { test } from '../../fixtures/fixtures';

test.setTimeout(90_000);

/**
 * What the browser itself says about the text fields of the wallet: it checks
 * the spelling of none. The `html` element of the page says so for all of them,
 * and as-typed.ts on the fields for secrets and payment data.
 */
async function expectNotSpellChecked(field: Locator) {
  await expect(field).toBeVisible();
  await expect(field).toHaveJSProperty('spellcheck', false);
}

test('the fields of a wallet that is set up', async ({ extensionId, onboardingPage, page }) => {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await page.getByTestId(OnboardingSelectors.SignInLink).click();
  const word = page.getByTestId('mnemonic-input-1');
  await expectNotSpellChecked(word);
  await word.focus();
  await expect(word).toHaveAttribute('type', 'text');
  await expectNotSpellChecked(word);

  await onboardingPage.enterMnemonicKey(
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
  );
  await page.getByTestId(OnboardingSelectors.SignInBtn).click();
  const password = page.getByTestId(OnboardingSelectors.NewPasswordInput);
  await expect(password).toHaveAttribute('type', 'password');
  await expectNotSpellChecked(password);
  // The eye that shows the password stands right after the field's box.
  await password.locator('xpath=../following-sibling::button').click();
  await expect(password).toHaveAttribute('type', 'text');
  await expectNotSpellChecked(password);
});

test('the fields of a send, of a cat form and of the locked wallet', async ({
  context,
  extensionId,
  homePage,
  onboardingPage,
  page,
  sendPage,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);

  await homePage.sendButton.click();
  await sendPage.selectBtcAndGoToSendForm();
  await expectNotSpellChecked(sendPage.recipientInput);
  await expectNotSpellChecked(sendPage.amountInput);

  await page.goto(`chrome-extension://${extensionId}/index.html#${RouteUrls.Cat21Transfer}`);
  await expectNotSpellChecked(page.locator('input[name="recipient"]'));
  await page.goto(`chrome-extension://${extensionId}/index.html#${RouteUrls.Cat21AgentPolicy}`);
  await expectNotSpellChecked(page.locator('textarea[name="allowedCounterpartiesRaw"]'));

  await page.goto(`chrome-extension://${extensionId}/index.html#${RouteUrls.Home}`);
  await homePage.lock();
  await expectNotSpellChecked(page.getByTestId(SettingsSelectors.EnterPasswordInput));
});

test('a field added to any page of the wallet', async ({ extensionId, page }) => {
  for (const name of ['index.html', 'popup.html', 'action-popup.html']) {
    await page.goto(`chrome-extension://${extensionId}/${name}`);
    const checked = await page.evaluate(() =>
      ['input', 'textarea', 'div'].map(tag => {
        const field = document.createElement(tag);
        if (tag === 'div') field.contentEditable = 'true';
        document.body.append(field);
        const { spellcheck } = field;
        field.remove();
        return spellcheck;
      })
    );
    expect(checked, name).toEqual([false, false, false]);
  }
});
