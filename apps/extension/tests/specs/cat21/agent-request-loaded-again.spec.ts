import { hexToBytes } from '@noble/hashes/utils';
import { expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { RECIPIENT, mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { storedWalletId } from '@tests/stored-wallet-id';

import { test } from '../../fixtures/fixtures';

/**
 * A mint an agent asks for, confirmed by a person in its window: what the agent
 * hears when the page is loaded again while the mint is on its way. The request
 * is stored as the relay of the native host stores it, and a second page of the
 * extension hears the answer as the service worker's relay does.
 */

const REQUEST_ID = 'e2e-loaded-again';
const MAY_HAVE_BEEN_SENT =
  'The transaction may have been sent. Check your activity before you try again.';

test('the page of an agent request, loaded again after its mint may have left', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  test.slow();
  await mockPlainSendAccount(context, [paymentCoin('aa', 100_000)]);
  // The node takes its time: it answers once the test is over.
  const posted: string[] = [];
  const answer = Promise.withResolvers<void>();
  await context.route('**/api/tx', async route => {
    const rawTx = route.request().postData() ?? '';
    posted.push(rawTx);
    await answer.promise;
    await route.fulfill({ body: btc.Transaction.fromRaw(hexToBytes(rawTx)).id });
  });
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);

  const relay = await context.newPage();
  await relay.goto(`chrome-extension://${extensionId}/index.html`);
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
  function answers() {
    return relay.evaluate(() => Reflect.get(window, 'answers'));
  }

  await page.goto(
    `chrome-extension://${extensionId}/index.html#/cat21-mint-confirm?cat21RequestId=${REQUEST_ID}`
  );
  const approve = page.getByTestId('cat21-confirmation-approve');
  await approve.click({ timeout: 20_000 });
  await expect.poll(() => posted.length, { timeout: 30_000 }).toBe(1);
  expect(await answers()).toEqual([]);

  await page.reload();
  const cancel = page.getByTestId('cat21-confirmation-reject');
  await expect(cancel).toBeVisible({ timeout: 20_000 });
  await cancel.click();
  await expect.poll(async () => (await answers()).length).toBe(1);
  const { id: txid } = btc.Transaction.fromRaw(hexToBytes(posted[0]));
  expect(await answers()).toEqual([
    {
      source: 'cat21-result-bus',
      requestId: REQUEST_ID,
      result: {
        ok: false,
        value: { reason: 'result-unknown', detail: `${txid}: ${MAY_HAVE_BEEN_SENT}` },
      },
    },
  ]);
  expect(posted).toHaveLength(1);
  answer.resolve();
});
