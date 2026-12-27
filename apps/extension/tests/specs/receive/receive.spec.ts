import { test } from '../../fixtures/fixtures';

test.describe('Receive Dialog', () => {
  test.describe.configure({ retries: 0 });

  test('That the Receive dialog renders and shows the correct assets', async ({
    extensionId,
    globalPage,
    onboardingPage,
    homePage,
  }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    await homePage.goToReceiveDialog();

    const dialog = homePage.page.getByRole('dialog');
    await test.expect(dialog.getByText('Choose asset')).toBeVisible();
    await test.expect(dialog.getByText('Tokens')).toBeVisible();
    await test.expect(dialog.getByText('Collectibles')).toBeVisible();
    await test.expect(dialog.getByText('Bitcoin (BTC)')).toBeVisible();
    await test.expect(dialog.getByText('For bitcoin only')).toBeVisible();
    // HACK -- Cat21: the Taproot address is where cats are received. Upstream:
    // await test.expect(dialog.getByText('Bitcoin Taproot')).toBeVisible();
    await test.expect(dialog.getByText('CAT-21 cats')).toBeVisible();
    await test.expect(dialog.getByText('Taproot address')).toBeVisible();
    // HACK -- Cat21: Stacks is switched off, so it has no row. Upstream:
    // await test.expect(dialog.getByText('Stacks')).toBeVisible();
    await test.expect(dialog.getByText('Stacks')).toHaveCount(0);
  });
});
