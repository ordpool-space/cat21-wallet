import { type BrowserContext, type Page, expect } from '@playwright/test';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';

/** A payment the account sent, which waits for a block. */
const waiting = {
  txid: 'cd'.repeat(32),
  status: { confirmed: false },
  vin: [
    {
      txid: 'ab'.repeat(32),
      vout: 0,
      prevout: { scriptpubkey_address: PAYMENT_ADDRESS, value: 51_000 },
    },
  ],
  vout: [{ scriptpubkey_address: RECIPIENT, value: 50_000 }],
};

/**
 * The history of the account's addresses, as `api` says at the time of the read: every read
 * fails, only that of the payment address has an answer, or no address has a history.
 */
async function serveHistory(context: BrowserContext) {
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  let api: 'fails' | 'answers in part' | 'answers' = 'fails';
  await context.route('**/api/address/*/txs', async route => {
    const isPayment = route.request().url().includes(PAYMENT_ADDRESS);
    if (api === 'answers') await route.fulfill({ json: [] });
    else if (api === 'answers in part' && isPayment) await route.fulfill({ json: [waiting] });
    else await route.fulfill({ status: 503, body: 'unavailable' });
  });
  return { answer: (how: 'answers in part' | 'answers') => void (api = how) };
}

/** Pictures at both widths of what `check` finds. */
async function shoot(page: Page, name: string, check: () => Promise<void>) {
  fs.mkdirSync(dir, { recursive: true });
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await check();
    await page.getByTestId(ActivitySelectors.ActivityList).scrollIntoViewIfNeeded();
    const file = path.join(dir, `${name}-${width}.png`);
    await page.screenshot({ path: file, animations: 'disabled', fullPage: true });
  }
}

for (const { name, how, after } of [
  { name: 'nothing', how: 'answers', after: 'No activity yet' },
  { name: 'a part', how: 'answers in part', after: 'Pending' },
] as const) {
  test(`the history on Home says why it could not be read, and then has ${name}`, async ({
    context,
    extensionId,
    homePage,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(180_000);
    const history = await serveHistory(context);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await homePage.clickActivityTab();

    const list = page.getByTestId(ActivitySelectors.ActivityList);
    const unavailable = page.getByTestId(ActivitySelectors.ActivityUnavailable);
    async function expectNotRead() {
      await expect(unavailable).toContainText('Activity unavailable', requestReady);
      await expect(unavailable).toContainText(/Reason: .*503/u);
      await expect(list).not.toContainText('No activity yet');
    }
    // The picture shows what stands there once the first read has ended, whatever it is.
    const ended = /Activity unavailable|No activity yet/u;
    await shoot(page, 'home-activity-not-read', () =>
      expect(list).toContainText(ended, requestReady)
    );
    await expectNotRead();

    history.answer(how);
    await expect(list).toContainText(after, requestReady);
    if (how === 'answers') {
      await expect(unavailable).toHaveCount(0);
    } else {
      await shoot(page, 'home-activity-read-in-part', () => expect(list).toContainText(after));
      await expectNotRead();
      await expect(list).toContainText(after);
    }
    await waitForOpenRequests(page, []);
  });
}
