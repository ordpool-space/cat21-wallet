import { expect } from '@playwright/test';

import { isOwnExtensionPageSender } from '@background/cat21/cat21-result-bus';

import { test } from '../../fixtures/fixtures';

/**
 * What the service worker sees as the sender of a message from a wallet page
 * that runs in a popup window, as the NMH relay opens one for an agent's
 * request (`chrome.windows.create({ type: 'popup' })`). The result bus accepts
 * a result only from one of the wallet's own pages (isOwnExtensionPageSender:
 * the extension's id and a URL on its origin). Chrome reports such a page with
 * a tab, so a check on the tab would refuse every real result; this spec pins
 * the sender Chrome reports and that the check accepts it.
 */
test('accepts the sender Chrome reports for a wallet page in a popup window', async ({
  context,
  extensionId,
}) => {
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');

  // Record the next probe message's sender in the service worker.
  await worker.evaluate(() => {
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (typeof message === 'object' && message !== null && 'senderProbe' in message) {
        Reflect.set(globalThis, 'cat21SenderProbe', {
          id: sender.id,
          url: sender.url,
          tab: sender.tab ? { id: sender.tab.id } : undefined,
        });
      }
    });
  });

  // The probe's own URL marks its window: on a fresh profile the wallet can
  // open other pages of its own (onboarding), which `waitForEvent('page')`
  // could catch instead.
  const probeUrl = `chrome-extension://${extensionId}/index.html?senderProbe=1#/`;
  await worker.evaluate(
    url => chrome.windows.create({ url, type: 'popup', width: 400, height: 600 }),
    probeUrl
  );
  await expect
    .poll(() => context.pages().some(p => p.url().startsWith(probeUrl.split('#')[0])))
    .toBe(true);
  const page = context.pages().find(p => p.url().startsWith(probeUrl.split('#')[0]));
  if (!page) throw new Error('the probe window did not open');
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => chrome.runtime.sendMessage({ senderProbe: true }));

  await expect
    .poll(() => worker.evaluate(() => Reflect.get(globalThis, 'cat21SenderProbe')))
    .toMatchObject({ id: extensionId });
  const sender: { id?: string; url?: string; tab?: { id?: number } } = await worker.evaluate(() =>
    Reflect.get(globalThis, 'cat21SenderProbe')
  );
  // Chrome gives the popup window's page a tab, so the tab cannot tell our
  // page from a content script; the URL can, and the result bus accepts the
  // sender exactly as Chrome reports it.
  expect(sender.url?.startsWith(`chrome-extension://${extensionId}/index.html?senderProbe=1`)).toBe(
    true
  );
  expect(typeof sender.tab?.id).toBe('number');
  expect(isOwnExtensionPageSender(sender, extensionId)).toBe(true);
});
