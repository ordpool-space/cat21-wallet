import { expect } from '@playwright/test';
import { mockPlainSendAccount } from '@tests/mocks/mock-plain-send-account';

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
