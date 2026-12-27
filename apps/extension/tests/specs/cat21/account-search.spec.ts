import { startLoopbackTestnet } from '@tests/fixtures/loopback-testnet';
import { OnboardingPage, TEST_ACCOUNT_SECRET_KEY } from '@tests/page-object-models/onboarding.page';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';

import { BITCOIN_API_BASE_URL_MAINNET } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';

/**
 * The built extension. A site opens the window of a request that names a testnet, whose bitcoin
 * API runs on this machine; the mainnet one is answered from what was captured.
 */
test.slow();

test('a wallet restored in the window of a testnet asks our server alone for its accounts', async ({
  context,
  extensionId,
  globalPage,
  homePage,
  onboardingPage,
  page,
}) => {
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithPublicTestWallet(extensionId);
  const testnet = await startLoopbackTestnet(page, extensionId, 'testnet');
  await homePage.lock();
  await page.goto('localhost:3000');
  const opened = context.waitForEvent('page');
  const answer = page.evaluate(
    "window.LeatherProvider.request('getAddresses', { network: 'testnet' }).catch(error => error)"
  );
  const popup = await opened;
  const asked: string[] = [];
  popup.on('request', request => {
    if (/\/api\/address\/bc1[a-z0-9]+$/u.test(request.url())) asked.push(request.url());
  });

  await popup.getByText('Forgot password?').click();
  const onboarding = new OnboardingPage(popup);
  await onboarding.enterMnemonicKey(TEST_ACCOUNT_SECRET_KEY);
  await popup.getByTestId(OnboardingSelectors.SignInBtn).click();
  await onboarding.setPassword();

  await test.expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThan(0);
  function elsewhere() {
    return asked.filter(url => !url.startsWith(BITCOIN_API_BASE_URL_MAINNET));
  }
  test.expect(elsewhere()).toEqual([]);
  // Two addresses of each of the first five accounts.
  await test.expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(10);
  test.expect(elsewhere()).toEqual([]);
  await popup.close();
  await answer;
  await testnet.stop();
});
