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

  // The probe's own URL marks its window. The message goes out from an init
  // script at the start of the document: the wallet app can close a window it
  // was not asked to show (closeWindow), and in CI it does so before a later
  // page.evaluate could run.
  const probeUrl = `chrome-extension://${extensionId}/index.html?senderProbe=1#/`;
  await context.addInitScript(() => {
    if (location.search.includes('senderProbe=1')) {
      void chrome.runtime.sendMessage({ senderProbe: true });
    }
  });
  await worker.evaluate(
    url => chrome.windows.create({ url, type: 'popup', width: 400, height: 600 }),
    probeUrl
  );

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
  const runtime = {
    id: extensionId,
    getURL: (path: string) => `chrome-extension://${extensionId}${path}`,
  };
  expect(isOwnExtensionPageSender(sender, runtime)).toBe(true);
});
