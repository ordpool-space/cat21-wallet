import { type BrowserContext, type Locator, type Page, expect } from '@playwright/test';
import { followRequests, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { takeUxPicture } from '@tests/fixtures/ux-picture';
import type { OnboardingPage } from '@tests/page-object-models/onboarding.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sendAndReceiveTexts } from '@shared/send-and-receive-texts';

import { test } from '../../fixtures/fixtures';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_1_TAPROOT_ADDRESS,
} from '../../mocks/constants';

/**
 * The cats of the account in the real extension, on the page "My cats" and on the tab of the
 * home screen, and what Receive says about its two addresses. cat21-ord's answers are routed:
 * the list of an address in the shape of the captured one (`fixtures/live-net/`), and each cat
 * from the captured record of cat 0, with its id, number and place changed.
 */

test.setTimeout(240_000);

const CAT21_ORD = 'https://ord.cat21.space';
const ownAddresses = [TEST_ACCOUNT_1_TAPROOT_ADDRESS, TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS];
/** The client asks again before a failed read counts as failed. */
const answered = { timeout: 30_000 };

const capturedCat: Record<string, unknown> = JSON.parse(
  fs.readFileSync(
    fileURLToPath(
      new URL(
        '../../../../../packages/services/src/infrastructure/api/cat21-ord/__fixtures__/cat-0.json',
        import.meta.url
      )
    ),
    'utf8'
  )
);

const views = [
  { name: '360', width: 360, height: 600, html: 'action-popup.html' },
  { name: '390', width: 390, height: 640, html: 'action-popup.html' },
  { name: 'browser-tab', width: 1280, height: 800, html: 'index.html' },
];
const places = [
  { name: 'home-tab', path: '/collectibles', noCats: 'No cats in this account yet.' },
  {
    name: 'page',
    path: '/cat21-list',
    noCats: 'No cats in this account yet. Mint your first one from the home screen.',
  },
];

interface Cat {
  txid: string;
  number: number;
  address: string;
}
function cat(index: number, address = TEST_ACCOUNT_1_TAPROOT_ADDRESS): Cat {
  return { txid: index.toString(16).padStart(2, '0').repeat(32), number: 1000 + index, address };
}

/** cat21-ord knows these cats, and no other one at the addresses of the account. */
async function serveCats(context: BrowserContext, cats: Cat[]) {
  for (const address of ownAddresses) {
    await context.route(`${CAT21_ORD}/address/${address}`, route =>
      route.fulfill({
        json: {
          outputs: [],
          cats: cats.filter(one => one.address === address).map(one => `${one.txid}i0`),
          cat_numbers: [],
          sat_balance: 0,
          runes_balances: [],
        },
      })
    );
  }
  for (const { txid, number, address } of cats) {
    await context.route(`${CAT21_ORD}/cat/${txid}i0`, route =>
      route.fulfill({
        json: { ...capturedCat, id: `${txid}i0`, number, address, satpoint: `${txid}:0:0` },
      })
    );
  }
}

interface Wallet {
  context: BrowserContext;
  extensionId: string;
  onboardingPage: OnboardingPage;
  page: Page;
}
async function openWallet({ context, extensionId, onboardingPage, page }: Wallet) {
  followRequests(context);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
}

/** Opens a page of the wallet that has read nothing yet, not even what an earlier one stored. */
async function openAfresh(page: Page, url: string) {
  await waitForOpenRequests(page, []);
  await page.goto('about:blank');
  const [worker] = page.context().serviceWorkers();
  await worker.evaluate(() => chrome.storage.local.remove('REACT_QUERY_OFFLINE_CACHE'));
  await page.goto(url);
}

/** Nothing is wider than the page itself, which the popup keeps at 390 in a narrower window. */
async function expectNothingWider(page: Page) {
  const wider = await page.evaluate(
    () => document.documentElement.scrollWidth - document.body.clientWidth
  );
  expect(wider).toBeLessThanOrEqual(0);
}

/** Where each line of a row on Receive begins, the row found by its QR button. */
async function lineStarts(qrButton: Locator) {
  return qrButton.evaluate(button => {
    const row = button.parentElement?.closest('button');
    if (!row) throw new Error('the QR button stands in no row');
    const starts: { text: string; x: number }[] = [];
    const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = texts.currentNode;
      // The names of the icons in the buttons of the row are not drawn.
      if (text.parentElement?.closest('button') !== row) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      starts.push({ text: text.textContent ?? '', x: range.getBoundingClientRect().x });
    }
    return starts;
  });
}

/** Runs once for the tab and once for the page, at each size. */
async function onEveryView(
  { extensionId, page }: Pick<Wallet, 'extensionId' | 'page'>,
  look: (picture: (state: string) => Promise<void>, noCats: string) => Promise<void>
) {
  for (const view of views) {
    await page.setViewportSize({ width: view.width, height: view.height });
    for (const place of places) {
      await openAfresh(page, `chrome-extension://${extensionId}/${view.html}#${place.path}`);
      await look(async state => {
        await expectNothingWider(page);
        await takeUxPicture(page, `my-cats-${state}-${place.name}-${view.name}`);
      }, place.noCats);
    }
  }
}

test('the tab asks cat21-ord for the same as the page, and nobody for anything else', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  await openWallet({ context, extensionId, onboardingPage, page });
  const asked: string[] = [];
  context.on('request', request => {
    if (!request.url().startsWith('chrome-extension://'))
      asked.push(`${request.method()} ${request.url()}`);
  });
  const lists = ownAddresses.map(address => `GET ${CAT21_ORD}/address/${address}`).sort();

  await openAfresh(page, `chrome-extension://${extensionId}/index.html#/`);
  const tab = page.getByTestId(HomePageSelectors.CollectiblesTabBtn);
  await expect(tab).toHaveText('My cats');
  await waitForOpenRequests(page, []);
  // What Home reads again in the meantime has been asked for before.
  const byHome = new Set(asked);
  expect(lists.filter(url => byHome.has(url))).toEqual([]);
  await tab.click();
  await expect(page.getByTestId('cat21-list-empty')).toBeVisible(answered);
  await waitForOpenRequests(page, []);
  expect([...new Set(asked)].filter(url => !byHome.has(url)).sort()).toEqual(lists);

  asked.length = 0;
  await openAfresh(page, `chrome-extension://${extensionId}/index.html#/cat21-list`);
  await expect(page.getByTestId('cat21-list-empty')).toBeVisible(answered);
  await waitForOpenRequests(page, []);
  const byPage = [...new Set(asked)].filter(url => url.includes(`${CAT21_ORD}/address/`));
  expect(byPage.sort()).toEqual(lists);
});

test('an account without cats says so', async ({ context, extensionId, onboardingPage, page }) => {
  await serveCats(context, []);
  await openWallet({ context, extensionId, onboardingPage, page });
  await onEveryView({ extensionId, page }, async (picture, noCats) => {
    await expect(page.getByTestId('cat21-list-empty')).toHaveText(noCats, answered);
    await picture('empty');
  });
});

test('a list that can’t be read never looks like an account without cats', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  await serveCats(context, [cat(1)]);
  // One of the two answers is missing, so a cat may be missing too.
  await context.route(`${CAT21_ORD}/address/${TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS}`, route =>
    route.fulfill({ status: 503, body: 'unavailable' })
  );
  await openWallet({ context, extensionId, onboardingPage, page });
  await onEveryView({ extensionId, page }, async picture => {
    const error = page.getByTestId('cat21-list-error');
    await expect(error).toBeVisible(answered);
    await expect(error.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(page.getByTestId('cat21-list-empty')).toHaveCount(0);
    await picture('unreadable');
  });
});

test('the list says that it loads until both addresses are answered', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  await serveCats(context, [cat(1)]);
  await openWallet({ context, extensionId, onboardingPage, page });
  const gate: { open?(): void } = {};
  let held = Promise.resolve();
  await context.route(
    `${CAT21_ORD}/address/${TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS}`,
    async route => {
      await held;
      await route.fallback();
    }
  );
  function hold() {
    held = new Promise(resolve => {
      gate.open = resolve;
    });
  }
  hold();
  await onEveryView({ extensionId, page }, async picture => {
    await expect(page.getByTestId('cat21-list-loading')).toBeVisible(answered);
    await expect(page.getByTestId('cat21-list-empty')).toHaveCount(0);
    await picture('loading');
    gate.open?.();
    await expect(page.getByTestId('cat21-list-rows')).toBeVisible(answered);
    hold();
  });
  gate.open?.();
});

test('one cat', async ({ context, extensionId, onboardingPage, page }) => {
  const only = cat(1);
  await serveCats(context, [only]);
  await openWallet({ context, extensionId, onboardingPage, page });
  await onEveryView({ extensionId, page }, async picture => {
    await expect(page.getByTestId(`cat21-list-cat-image-${only.txid}`)).toBeVisible(answered);
    await expect(page.getByTestId(`cat21-list-cat-name-${only.txid}`)).toContainText('1001');
    await expect(page.getByTestId(`cat21-list-transfer-${only.txid}`)).toBeEnabled();
    await picture('one');
  });
});

test('many cats, the last at the payment address', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  const cats = [
    ...Array.from({ length: 11 }, (_, index) => cat(index + 1)),
    cat(12, TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS),
  ];
  const [last] = cats.slice(-1);
  await serveCats(context, cats);
  await openWallet({ context, extensionId, onboardingPage, page });
  await onEveryView({ extensionId, page }, async picture => {
    for (const { txid } of cats)
      await expect(page.getByTestId(`cat21-list-cat-image-${txid}`)).toBeVisible(answered);
    await expect(page.getByTestId(/^cat21-list-card-/u)).toHaveCount(cats.length);
    await picture('many');
    await expect(page.getByTestId(`cat21-list-transfer-${last.txid}`)).toHaveCount(0);
    await page.getByTestId(`cat21-list-payment-address-${last.txid}`).scrollIntoViewIfNeeded();
    await picture('many-end');
  });
});

test('a cat that could not be loaded says so at either address', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  const movable = cat(1);
  const other = cat(2, TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS);
  await serveCats(context, [movable, other]);
  await context.route(`${CAT21_ORD}/cat/**`, route =>
    route.fulfill({ status: 503, body: 'unavailable' })
  );
  await openWallet({ context, extensionId, onboardingPage, page });
  await onEveryView({ extensionId, page }, async picture => {
    await expect(page.getByTestId(`cat21-list-cat-error-${movable.txid}`)).toContainText(
      'This cat could not be loaded, so it can’t be sent or listed.',
      answered
    );
    await expect(
      page
        .getByTestId(`cat21-list-cat-error-${other.txid}`)
        .getByText('This cat could not be loaded.', { exact: true })
    ).toBeVisible(answered);
    await picture('one-not-loaded');
  });
});

test('Receive says which address is for cats, and shows it', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  await openWallet({ context, extensionId, onboardingPage, page });
  for (const view of views) {
    await page.setViewportSize({ width: view.width, height: view.height });
    const url = `chrome-extension://${extensionId}/${view.html}`;
    await openAfresh(page, `${url}#/`);
    await page.getByTestId(HomePageSelectors.ReceiveCryptoAssetBtn).click();
    const sheet = page.getByRole('dialog');
    // A narrow window asks first whether to send or to receive.
    if (view.width < 768) {
      const receive = sheet.getByRole('button', { name: /^Receive/u });
      await expect(receive).toContainText(sendAndReceiveTexts.receive);
      await expect(sheet.getByRole('button', { name: /^Send/u })).toContainText(
        sendAndReceiveTexts.send
      );
      await takeUxPicture(page, `transfer-sheet-${view.name}`);
      await receive.click();
    }
    await expect(sheet.getByText('Bitcoin (BTC)')).toBeVisible();
    await expect(sheet.getByText('For bitcoin only')).toBeVisible();
    await expect(sheet.getByText('CAT-21 cats')).toBeVisible();
    await expect(sheet.getByText('Taproot address')).toBeVisible();
    for (const row of [
      HomePageSelectors.ReceiveBtcTaprootQrCodeBtn,
      HomePageSelectors.ReceiveBtcNativeSegwitQrCodeBtn,
    ]) {
      const lines = await lineStarts(sheet.getByTestId(row));
      // The title, what the address is for, and the address.
      expect(lines).toHaveLength(3);
      expect(lines).toEqual(lines.map(({ text }) => ({ text, x: lines[0].x })));
    }
    await expectNothingWider(page);
    await takeUxPicture(page, `receive-sheet-${view.name}`);

    for (const [path, address] of [
      ['btc', TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS],
      ['btc-taproot', TEST_ACCOUNT_1_TAPROOT_ADDRESS],
    ]) {
      await openAfresh(page, `${url}#/receive/${path}`);
      await expect(page.getByTestId(SharedComponentsSelectors.AddressDisplayer)).toHaveText(
        address
      );
      await expect(page.getByText(sendAndReceiveTexts.paymentAddress)).toHaveCount(
        path === 'btc' ? 1 : 0
      );
      await expect(page.getByText('This wallet only indexes cats')).toBeVisible();
      await expectNothingWider(page);
      await takeUxPicture(page, `receive-${path}-${view.name}`);
      // The whole address can be scrolled above the button, which stays in the window.
      const shown = page.getByTestId(SharedComponentsSelectors.AddressDisplayer);
      await shown.scrollIntoViewIfNeeded();
      const copy = page.getByRole('button', { name: 'Copy address' });
      await expect(copy).toBeInViewport({ ratio: 1 });
      const [addressBox, copyBox] = [await shown.boundingBox(), await copy.boundingBox()];
      if (!addressBox || !copyBox) throw new Error('the address or its button is not laid out');
      expect(addressBox.y + addressBox.height).toBeLessThanOrEqual(copyBox.y);
      await takeUxPicture(page, `receive-${path}-end-${view.name}`);
    }
  }
});
