import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';
import { closeOnceAnswered, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { openTestSite } from '@tests/fixtures/test-site';
import { TEST_ACCOUNT_1_TAPROOT_ADDRESS } from '@tests/mocks/constants';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  coinAt,
  mockPlainSendAccount,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { esploraTransaction } from '@tests/unit/esplora-tx-fetch';
import fs from 'node:fs';
import path from 'node:path';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/**
 * Pictures of the amounts in the window of a signPsbt request, at 360 and 390 px. Each state
 * checks its amounts first, so that a picture shows what its name says, and measures that
 * nothing is wider than the window and that every amount is in one piece inside its card.
 */

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';
const widths = [390, 360];
const long = 123_456_789_012;
const longText = '123\\s456\\s789\\s012\\ssats';
const longWithValue = `${longText}\\s\\(\\$73,176,542\\.55\\)`;

function requireKey({ publicKey }: HDKey) {
  if (!publicKey) throw new Error('The test key is not complete');
  return publicKey;
}
function addressOf(payment: { address?: string }) {
  if (!payment.address) throw new Error('The script has no address');
  return payment.address;
}
/** The payment account of the wallet `signInWithTestAccount` signs in, and its key 0/0. */
const accountXpub =
  'xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8';
const paymentKey = requireKey(HDKey.fromExtendedKey(accountXpub).deriveChild(0).deriveChild(0));
if (addressOf(btc.p2wpkh(paymentKey)) !== PAYMENT_ADDRESS)
  throw new Error('The policy has the key of another wallet');
/** Keys and addresses of nobody in this window. */
const strangerKey = requireKey(HDKey.fromMasterSeed(new Uint8Array(32).fill(7)));
const strangers = [1, 2, 3].map(tag =>
  btc.Address().encode({ type: 'wpkh', hash: new Uint8Array(20).fill(tag) })
);
const policy = btc.p2wsh(btc.p2ms(1, [strangerKey, paymentKey]));
const descriptor = `wsh(multi(1,${bytesToHex(strangerKey)},${accountXpub}/0/0))`;

type Coin = ReturnType<typeof coinAt>;
interface State {
  name: string;
  coins: Coin[];
  outputs: [to: string, amount: number][];
  descriptor?: string;
  /** What the window says once everything is read. */
  shows: string[];
  isListOpen?: boolean;
  hasNoPrice?: boolean;
  isOnTestNetwork?: boolean;
  /** The amounts of the totals stand on the line of their label. */
  isBesideLabel?: boolean;
}

/** The one coin of `sale` that is the account's, with all it carries, and who gets it. */
const statement =
  'I give away Inscription f7d82669…8a2d6di0, the uncommon sat from block\\s814801, the uncommon sat from block\\s814802 and 195 more and the';
const buyer = 'they sit on to bc1qw508…7kv8f3t4 for';
const sale = {
  coins: [
    { ...coinAt(TEST_ACCOUNT_1_TAPROOT_ADDRESS, 'a1', long), inscribed: true },
    coinAt(addressOf(btc.p2wpkh(strangerKey)), 'a2', long + 1_000),
  ],
  outputs: [
    [RECIPIENT, long],
    [PAYMENT_ADDRESS, long],
  ] satisfies State['outputs'],
};
/** A payment, change to the ordinals address, and a fee. */
function payment(sent: number, kept: number, fee: number): Pick<State, 'coins' | 'outputs'> {
  return {
    coins: [coinAt(PAYMENT_ADDRESS, 'a1', sent + kept + fee)],
    outputs: [
      [RECIPIENT, sent],
      [TEST_ACCOUNT_1_TAPROOT_ADDRESS, kept],
    ],
  };
}
const states: State[] = [
  {
    name: 'everyday',
    ...payment(5_000, 250_000, 500),
    isListOpen: true,
    isBesideLabel: true,
    shows: [
      "You'll transfer[\\s\\S]*255\\s500\\ssats\\s\\(\\$151\\.44\\)",
      "You'll receive[\\s\\S]*250\\s000\\ssats\\s\\(\\$148\\.18\\)",
      'Outputs[\\s\\S]*8f3t45\\s000\\ssats\\s\\(\\$2\\.96\\)',
      'Transaction fee\\s*500\\ssats\\s\\(\\$0\\.30\\)',
    ],
  },
  {
    name: 'millions',
    ...payment(8_400_000, 45_000_000, 1_200_000),
    isListOpen: true,
    shows: [
      "You'll transfer[\\s\\S]*54\\s600\\s000\\ssats\\s\\(\\$32,363\\.06\\)",
      "You'll receive[\\s\\S]*45\\s000\\s000\\ssats\\s\\(\\$26,672\\.85\\)",
      'Outputs[\\s\\S]*8\\s400\\s000\\ssats\\s\\(\\$4,978\\.93\\)',
      'Transaction fee\\s*1\\s200\\s000\\ssats\\s\\(\\$711\\.28\\)',
    ],
  },
  {
    name: 'inputs-and-outputs',
    coins: [coinAt(PAYMENT_ADDRESS, 'a1', 2 * long + 1_000)],
    outputs: [
      [RECIPIENT, long],
      [PAYMENT_ADDRESS, long],
    ],
    isListOpen: true,
    shows: ['Approve', 'You', longWithValue, 'Transaction fee\\s*1\\s000\\ssats\\s\\(\\$0\\.59\\)'],
  },
  {
    name: 'policy',
    coins: [coinAt(addressOf(policy), 'a1', 3 * long + 1_000)],
    outputs: strangers.map(address => [address, long]),
    descriptor,
    shows: [
      'Amount leaving policy\\s*Total\\s*370\\s370\\s368\\s036\\ssats\\s\\(\\$',
      `Sending to[\\s\\S]*${longWithValue}[\\s\\S]*${longWithValue}[\\s\\S]*${longWithValue}`,
    ],
  },
  {
    name: 'transfer-receive-fee',
    coins: [coinAt(PAYMENT_ADDRESS, 'a1', 3 * long)],
    outputs: [
      [RECIPIENT, long],
      [TEST_ACCOUNT_1_TAPROOT_ADDRESS, long],
    ],
    shows: [
      "You'll transfer[\\s\\S]*370\\s370\\s367\\s036\\ssats\\s\\(\\$",
      `You'll receive[\\s\\S]*${longWithValue}`,
      `Transaction fee\\s*${longWithValue}`,
    ],
  },
  {
    name: 'tick',
    ...sale,
    shows: [`${statement} ${longWithValue} ${buyer} ${longWithValue}\\.`],
  },
  {
    name: 'very-high-fee',
    coins: [coinAt(PAYMENT_ADDRESS, 'a1', long + 5_000)],
    outputs: [[RECIPIENT, 5_000]],
    shows: [`The fee is very high: ${longWithValue}`, `Transaction fee\\s*${longWithValue}`],
  },
  {
    name: 'without-a-price',
    ...sale,
    hasNoPrice: true,
    isListOpen: true,
    shows: [`${statement} ${longText} ${buyer} ${longText}\\.`],
  },
  {
    name: 'test-network',
    coins: [coinAt(PAYMENT_ADDRESS, 'a1', 2 * long + 1_000)],
    outputs: [
      [RECIPIENT, long],
      [PAYMENT_ADDRESS, long],
    ],
    isOnTestNetwork: true,
    isListOpen: true,
    shows: ['Network: Testnet4', "You'll transfer[\\s\\S]*123\\s456\\s790\\s012\\ssats"],
  },
];

function scriptOf(address: string) {
  return btc.OutScript.encode(btc.Address().decode(address));
}

// The dollar rate of the captured answer in tests/mocks/mock-market-data.ts.
async function mockPrice(context: BrowserContext, isKnown: boolean) {
  await context.route('**/api.ordpool.space/api/v1/prices', route =>
    route.fulfill(isKnown ? { json: { time: 1795878000, USD: 59273 } } : { status: 503, body: '' })
  );
}

/** The coins under their addresses of testnet4, where the window looks for them. */
async function mockTestNetwork(context: BrowserContext, coins: Coin[]) {
  const { bitcoinUrl } = defaultNetworksKeyedById.testnet4.chain.bitcoin;
  for (const { address, txid, value } of coins) {
    const script = scriptOf(address);
    const output = {
      scriptpubkey: bytesToHex(script),
      scriptpubkey_address: btc.Address(btc.TEST_NETWORK).encode(btc.OutScript.decode(script)),
      value,
    };
    await context.route(`${bitcoinUrl}/tx/${txid}`, route =>
      route.fulfill({ json: esploraTransaction(txid, [output]) })
    );
  }
}

async function openRequest(context: BrowserContext, site: Page, state: State) {
  const tx = new btc.Transaction();
  for (const { address, txid, value, vout } of state.coins) {
    const witnessUtxo = { script: scriptOf(address), amount: BigInt(value) };
    tx.addInput({ txid: hexToBytes(txid), index: vout, witnessUtxo });
  }
  for (const [to, amount] of state.outputs) tx.addOutputAddress(to, BigInt(amount));
  const request = JSON.stringify({
    hex: bytesToHex(tx.toPSBT()),
    network: state.isOnTestNetwork ? 'testnet4' : 'mainnet',
    ...(state.descriptor ? { descriptor: state.descriptor } : {}),
  });
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.LeatherProvider.request('signPsbt', ${request}).catch(error => error)`
  );
  const popup = await popupOpens;
  await popup.evaluate(() => {
    window.close = () => undefined;
  });
  return { answer, popup };
}

/** What sticks out: a part that scrolls sideways, or one of the request beyond an edge. */
function tooWide(popup: Page) {
  return popup.evaluate(() => {
    function nameOf(part: Element) {
      return `${part.tagName.toLowerCase()} "${(part.textContent ?? '').slice(0, 60)}"`;
    }
    const root = document.documentElement;
    const region = document.querySelector('[role="region"][aria-label="Transaction"]');
    if (!region) return ['The window has no request'];
    const scrolling = [root, document.body, region]
      .filter(part => part.scrollWidth > part.clientWidth)
      .map(part => `${nameOf(part)}: ${part.scrollWidth} in ${part.clientWidth}`);
    const beyond = [...region.querySelectorAll('*')]
      .filter(part => {
        const { left, right, width } = part.getBoundingClientRect();
        return width > 0 && (left < -0.5 || right > root.clientWidth + 0.5);
      })
      .map(part => `${nameOf(part)} ends at ${part.getBoundingClientRect().right}`);
    return [...scrolling, ...beyond];
  });
}

/** Every amount on the screen with the space its card has for it, the padding left out. */
function readAmounts(popup: Page) {
  return popup.evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="Transaction"]');
    if (!region) throw new Error('The window has no request');
    function spaceOf(text: Node) {
      for (let part = text.parentElement; part; part = part.parentElement) {
        const style = getComputedStyle(part);
        const [left, right] = [parseFloat(style.paddingLeft), parseFloat(style.paddingRight)];
        if (left > 0 && right > 0) {
          const box = part.getBoundingClientRect();
          return {
            from: box.left + parseFloat(style.borderLeftWidth) + left,
            to: box.right - parseFloat(style.borderRightWidth) - right,
          };
        }
      }
      throw new Error(`No card around ${text.textContent}`);
    }
    const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
    const amounts = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of (node.textContent ?? '').matchAll(/\d[\d\s]*\ssats\b|\(\$[\d,.]+\)/gu)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const { left, right, width } = range.getBoundingClientRect();
        // A closed list has no size.
        if (width === 0) continue;
        const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size;
        amounts.push({ text: match[0], left, right, lines, ...spaceOf(node) });
      }
    }
    return amounts;
  });
}

/** The amounts that leave the space of their card or break inside. */
function outOfCard(amounts: Awaited<ReturnType<typeof readAmounts>>) {
  return amounts.flatMap(({ text, left, right, lines, from, to }) =>
    left < from - 0.5 || right > to + 0.5 || lines > 1
      ? [`"${text}" from ${left} to ${right} on ${lines} line(s), its card has ${from} to ${to}`]
      : []
  );
}

/** The totals whose amount stands below "Bitcoin", not beside it. */
function belowLabel(popup: Page) {
  return popup.evaluate(() =>
    [...document.querySelectorAll('span')]
      .filter(label => label.textContent === 'Bitcoin')
      .flatMap(label => {
        const amount = label.nextElementSibling;
        if (!amount) return ['A label without an amount'];
        const isBelow = amount.getBoundingClientRect().top >= label.getBoundingClientRect().bottom;
        return isBelow ? [amount.textContent] : [];
      })
  );
}

// Signing in and the scan of the coins each take a while.
test.setTimeout(240_000);

for (const state of states) {
  test(`picture: ${state.name}`, async ({ context, extensionId, onboardingPage, page }) => {
    await mockPlainSendAccount(context, state.coins);
    await mockPrice(context, !state.hasNoPrice);
    if (state.isOnTestNetwork) await mockTestNetwork(context, state.coins);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await connectSite(context);
    await waitForOpenRequests(page, []);
    await openTestSite(page);
    fs.mkdirSync(dir, { recursive: true });

    const { answer, popup } = await openRequest(context, page, state);
    await popup.setViewportSize({ width: widths[0], height: 756 });
    const region = popup.getByRole('region', { name: 'Transaction' });
    const waitsFor = popup.getByTestId(SendCryptoAssetSelectors.PsbtToRead);
    await expect(region).toBeVisible({ timeout: 90_000 });
    if (state.isListOpen) await popup.getByText('See details').first().click();
    for (const text of state.shows) {
      await expect(region).toContainText(new RegExp(text, 'u'), { timeout: 90_000 });
    }
    // Everything is read: Confirm waits for the person, or for nothing.
    await expect
      .poll(
        async () => {
          await region.evaluate(part => part.scrollTo({ top: part.scrollHeight }));
          return (await waitsFor.allTextContents()).join();
        },
        { timeout: 90_000 }
      )
      .not.toMatch(/^(?:Checking|Scroll)/u);
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toHaveCount(0);
    const text = (await region.textContent()) ?? '';
    expect(text).not.toContain('BTC');
    if (state.hasNoPrice || state.isOnTestNetwork) expect(text).not.toContain('$');
    await popup.addStyleTag({ content: '* { opacity: 1 !important }' });

    for (const width of widths) {
      // The window as a person sees it, from its top, and the whole request.
      for (const [part, height] of [
        ['window', 756],
        ['whole', 2_000],
      ] as const) {
        await popup.setViewportSize({ width, height });
        await region.evaluate(element => element.scrollTo({ top: 0 }));
        await popup.screenshot({
          path: path.join(dir, `sats-window-${state.name}-${width}-${part}.png`),
          animations: 'disabled',
        });
        // Soft, so that a part that is too wide still leaves every picture.
        expect.soft(await tooWide(popup), `${state.name} at ${width} px`).toEqual([]);
      }
      const amounts = await readAmounts(popup);
      // eslint-disable-next-line no-console
      console.log(`AMOUNTS ${state.name} at ${width} px: ${JSON.stringify(amounts)}`);
      expect(amounts.length, 'The window shows amounts').toBeGreaterThan(0);
      expect.soft(outOfCard(amounts), `${state.name} at ${width} px, cards`).toEqual([]);
      if (state.isBesideLabel) {
        expect.soft(await belowLabel(popup), `${state.name} at ${width} px, labels`).toEqual([]);
      }
    }
    await closeOnceAnswered(popup);
    expect(await answer).toHaveProperty('error');
  });
}
