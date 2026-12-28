import { type Page, expect } from '@playwright/test';
import { publicTestFingerprint } from '@tests/page-object-models/onboarding.page';

import { test } from '../../fixtures/fixtures';
import { changeStoredState, runningNetworks } from '../../fixtures/stored-state';
import { REGTEST_NETWORK_ID, switchToRegtestNetwork } from '../cat21-chain/regtest-harness';

/*
 * A page of the wallet saves its whole state some ticks after each change of it. A test that
 * writes the network into the stored state has to win over such a save, or it runs on mainnet
 * from then on. The save is held back here until the network is written or the page is left,
 * whichever comes first, so the order is the same on any machine.
 */
async function holdNextSave(page: Page, networkId: string) {
  await page.evaluate(network => {
    const { local } = chrome.storage;
    const set = local.set.bind(local);
    let letGo: (() => Promise<void>) | undefined;
    Object.assign(window, { specIsSaveHeld: () => letGo !== undefined });
    // A page that is left lets its save go first, as a save that is under way.
    window.addEventListener('pagehide', () => void letGo?.());
    Object.defineProperty(local, 'set', {
      async value(items: Record<string, { networks?: { currentNetworkId?: string } }>) {
        const root = items['persist:root'];
        if (root === undefined) return set(items);
        if (root.networks?.currentNetworkId === network) {
          await set(items);
          return letGo?.();
        }
        return new Promise<void>((resolve, reject) => {
          letGo = async () => {
            letGo = undefined;
            await set(items).then(resolve, reject);
          };
        });
      },
    });
  }, networkId);
}

test('runs on the network a test chose, also when a page was about to save its state', async ({
  extensionId,
  globalPage,
  onboardingPage,
  page,
}) => {
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithPublicTestWallet(extensionId);
  await holdNextSave(page, REGTEST_NETWORK_ID);
  await page.evaluate(
    fingerprint => window.debug.setHighestAccountIndex(fingerprint, 3),
    publicTestFingerprint
  );
  await expect.poll(() => page.evaluate('specIsSaveHeld()')).toBe(true);

  await switchToRegtestNetwork(page, extensionId);

  const { currentNetworkId } = await runningNetworks(page);
  expect(currentNetworkId).toBe(REGTEST_NETWORK_ID);
});

test('says so when the wallet stores no state that a test could change', async ({
  context,
  extensionId,
  page,
}) => {
  const [worker] = context.serviceWorkers();
  await worker.evaluate(() => chrome.storage.local.remove('persist:root'));
  await expect(changeStoredState(page, extensionId, stored => stored)).rejects.toThrow(
    'The wallet has no stored state to change'
  );
});
