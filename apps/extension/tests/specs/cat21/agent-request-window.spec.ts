import { hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { RECIPIENT, mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { storedWalletId } from '@tests/stored-wallet-id';

import { test } from '../../fixtures/fixtures';

/**
 * A mint an agent asks for, in a window opened as the service worker opens it
 * (`background/popup.ts`): of the type popup, at the address of the request, with no page
 * behind it. The request is stored as the relay of the native host stores it, and another page
 * of the extension hears the answers as the service worker's relay does.
 */

const REQUEST_ID = 'e2e-agent-window';

interface Answer {
  result: { ok: boolean; value: { kind?: string; detail?: string } };
}

async function openRequest(context: BrowserContext, relay: Page, extensionId: string) {
  await relay.evaluate(
    async ({ id, recipient, walletId }) => {
      const answers: unknown[] = [];
      Reflect.set(window, 'answers', answers);
      chrome.runtime.onMessage.addListener((message: { source?: string }) => {
        if (message.source === 'cat21-result-bus') answers.push(message);
      });
      await chrome.storage.session.set({
        [`cat21-request-${id}`]: {
          intent: { recipient, feeRate: 5, mode: 'manual' },
          transport: 'mcp-nmh',
          walletId,
          stashedAt: Date.now(),
        },
      });
    },
    { id: REQUEST_ID, recipient: RECIPIENT, walletId: await storedWalletId(relay) }
  );
  const [worker] = context.serviceWorkers();
  const opened = context.waitForEvent('page');
  await worker.evaluate(
    url => chrome.windows.create({ url, type: 'popup', width: 390, height: 756, focused: true }),
    `chrome-extension://${extensionId}/popup.html#/cat21-mint-confirm?cat21RequestId=${REQUEST_ID}`
  );
  return await opened;
}

/** What the agent was told, in turn: what was made, or why nothing was. */
async function told(relay: Page): Promise<(string | undefined)[]> {
  const answers = await relay.evaluate((): Answer[] => Reflect.get(window, 'answers'));
  return answers.map(({ result }) => (result.ok ? result.value.kind : result.value.detail));
}

/** Presses Approve if it can be pressed, and gives what it starts its time. */
async function pressIfPossible(popup: Page, posted: string[]) {
  const approve = popup.getByTestId('cat21-confirmation-approve');
  // The button is on a second after the page is complete, so it gets its time.
  const canBePressed = await expect(approve)
    .toBeEnabled({ timeout: 5_000 })
    .then(
      () => true,
      () => false
    );
  if (!canBePressed) return;
  const before = posted.length;
  await approve.click();
  // Not every click sends; what counts is how many did in the end.
  await expect
    .poll(() => posted.length, { timeout: 10_000 })
    .toBeGreaterThan(before)
    .catch(() => undefined);
}

for (const [button, answer, sent] of [
  ['approve', 'broadcast', 1],
  ['reject', 'user-rejected', 0],
] as const) {
  test.describe(`the window of an agent request after "${button}"`, () => {
    test.slow();

    async function prepare(context: BrowserContext) {
      // Three coins, so that a second and a third mint could be paid for.
      await mockPlainSendAccount(
        context,
        ['aa', 'bb', 'cc'].map(name => paymentCoin(name, 100_000))
      );
      const posted: string[] = [];
      await context.route('**/api/tx', async route => {
        const rawTx = route.request().postData() ?? '';
        posted.push(rawTx);
        await route.fulfill({ body: btc.Transaction.fromRaw(hexToBytes(rawTx)).id });
      });
      return posted;
    }

    test('closes once the agent has its answer', async ({
      context,
      page,
      extensionId,
      onboardingPage,
    }) => {
      const posted = await prepare(context);
      await page.goto(`chrome-extension://${extensionId}/index.html`);
      await onboardingPage.signInWithTestAccount(extensionId);
      const popup = await openRequest(context, page, extensionId);
      await expect(popup.getByTestId('cat21-confirmation-approve')).toBeEnabled({
        timeout: 30_000,
      });
      const closed = popup.waitForEvent('close', { timeout: 30_000 });
      await popup.getByTestId(`cat21-confirmation-${button}`).click();
      await closed;
      expect(await told(page)).toEqual([answer]);
      expect(posted).toHaveLength(sent);
      // The tab in which the person opened the wallet stays.
      expect(page.isClosed()).toBe(false);
    });

    test('takes no second and no third click when the browser does not close it', async ({
      context,
      page,
      extensionId,
      onboardingPage,
    }) => {
      const posted = await prepare(context);
      await page.goto(`chrome-extension://${extensionId}/index.html`);
      await onboardingPage.signInWithTestAccount(extensionId);
      await context.addInitScript(() => {
        window.close = () => {
          // The browser does not close it.
        };
      });
      const popup = await openRequest(context, page, extensionId);
      await expect(popup.getByTestId('cat21-confirmation-approve')).toBeEnabled({
        timeout: 30_000,
      });
      await popup.getByTestId(`cat21-confirmation-${button}`).click();
      await expect.poll(async () => (await told(page)).length, { timeout: 30_000 }).toBe(1);

      await pressIfPossible(popup, posted);
      await pressIfPossible(popup, posted);
      expect({ told: await told(page), sent: posted.length }).toEqual({ told: [answer], sent });

      await popup.reload();
      await expect(popup.getByTestId('cat21-confirm-expired')).toBeVisible({ timeout: 20_000 });
      expect({ told: await told(page), sent: posted.length }).toEqual({ told: [answer], sent });
    });
  });
}
