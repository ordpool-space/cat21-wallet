import { expect } from '@playwright/test';
import { mockPlainSendAccount } from '@tests/mocks/mock-plain-send-account';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { test } from '../../fixtures/fixtures';

/** On an account without activity the feedback button stands below the picture. */
test('the feedback button covers nothing of an empty activity list', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  test.slow();
  await mockPlainSendAccount(context, []);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await page.getByTestId('tab-activity').click();
  const text = page.getByText('No activity yet');
  const button = page.getByRole('button', { name: 'Give feedback' });

  await expect(text).toBeVisible({ timeout: 30_000 });
  for (const height of [844, 600]) {
    await page.setViewportSize({ width: 390, height });
    const [above, below] = [await text.boundingBox(), await button.boundingBox()];
    if (!above || !below) throw new Error('The page lacks the text or the button');
    expect(below.y).toBeGreaterThanOrEqual(above.y + above.height);
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 1 });
  }
});

/** An account without tokens fits on one small screen, button included. */
test('the feedback button is whole on the home page while the balance loads', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  test.slow();
  await mockPlainSendAccount(context, []);
  const reads = Promise.withResolvers<void>();
  await context.route('**/api/address/**', async route => {
    await reads.promise;
    await route.fallback();
  });
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await page.setViewportSize({ width: 390, height: 600 });
  const button = page.getByRole('button', { name: 'Give feedback' });

  await expect(button).toBeVisible();
  await expect(page.locator('[data-state="loading"]').first()).toBeVisible();
  await expect(page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText)).toHaveCount(0);
  await expect(button).toBeInViewport({ ratio: 1 });
  reads.resolve();
});
