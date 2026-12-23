import { expect } from '@playwright/test';

import { test } from '../../fixtures/fixtures';

/**
 * Both buttons of each cat form lie within the window at the width the wallet
 * opens it with, and share that width.
 */

const windowWidth = 390;
const forms = [
  { path: '/cat21-mint', submit: 'cat21-mint-form-submit' },
  { path: '/cat21-transfer', submit: 'cat21-transfer-form-submit' },
  { path: '/cat21-create-ask', submit: 'cat21-create-ask-form-submit' },
  { path: '/cat21-agent-policy', submit: 'cat21-agent-policy-save' },
];

test('both buttons of each cat form lie within the window', async ({
  extensionId,
  globalPage,
  onboardingPage,
  page,
}) => {
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithTestAccount(extensionId);
  await page.setViewportSize({ width: windowWidth, height: 600 });

  for (const { path, submit } of forms) {
    await page.goto(`chrome-extension://${extensionId}/index.html#${path}`);
    const button = page.getByTestId(submit);
    await expect(button, path).toBeVisible();
    const cancel = await page.getByRole('button', { name: 'Cancel' }).boundingBox();
    const confirm = await button.boundingBox();
    if (!cancel || !confirm) throw new Error(`${path} has no buttons`);
    expect(cancel.x, path).toBeGreaterThanOrEqual(0);
    expect(confirm.x, path).toBeGreaterThanOrEqual(cancel.x + cancel.width);
    expect(confirm.x + confirm.width, path).toBeLessThanOrEqual(windowWidth);
    expect(confirm.width, path).toBe(cancel.width);
  }
});
