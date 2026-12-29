import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { closeOnceAnswered, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { openTestSite } from '@tests/fixtures/test-site';
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  coinAt,
  mockPlainSendAccount,
} from '@tests/mocks/mock-plain-send-account';
import { TEST_ACCOUNT_SECRET_KEY } from '@tests/page-object-models/onboarding.page';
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
 * nothing is wider than the window.
 */

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';
const widths = [390, 360];
const long = 123_456_789_012;
const longText = '123\\s456\\s789\\s012\\ssats';
const longWithValue = `${longText}\\s\\(\\$73,176,542\\.55\\)`;

const seed = HDKey.fromMasterSeed(mnemonicToSeedSync(TEST_ACCOUNT_SECRET_KEY));
function keyAt(keyPath: string) {
  const { publicKey } = seed.derive(keyPath);
  if (!publicKey) throw new Error(`No key at ${keyPath}`);
  return publicKey;
}
function addressOf(payment: { address?: string }) {
  if (!payment.address) throw new Error('The script has no address');
  return payment.address;
}
const ordinalsAddress = addressOf(btc.p2tr(keyAt("m/86'/0'/0'/0/0").slice(1)));
/** Keys and addresses of nobody in this window. */
const strangerKey = keyAt("m/84'/0'/77'/0/0");
const strangers = [1, 2, 3].map(tag =>
  btc.Address().encode({ type: 'wpkh', hash: new Uint8Array(20).fill(tag) })
);
const policy = btc.p2wsh(btc.p2ms(1, [strangerKey, keyAt("m/84'/0'/0'/0/0")]));
const accountKey = seed.derive("m/84'/0'/0'").publicExtendedKey;
const descriptor = `wsh(multi(1,${bytesToHex(strangerKey)},${accountKey}/0/0))`;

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
}

const statement = 'I give away Inscription .+ and the';
const sale = {
  coins: [
    { ...coinAt(ordinalsAddress, 'a1', long), inscribed: true },
    coinAt(addressOf(btc.p2wpkh(strangerKey)), 'a2', long + 1_000),
  ],
  outputs: [
    [RECIPIENT, long],
    [PAYMENT_ADDRESS, long],
  ] satisfies State['outputs'],
};
const states: State[] = [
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
      [ordinalsAddress, long],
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
    shows: [`${statement} ${longWithValue} it sits on to \\S+ for ${longWithValue}\\.`],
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
    shows: [`${statement} ${longText} it sits on to \\S+ for ${longText}\\.`],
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
    }
    await closeOnceAnswered(popup);
    expect(await answer).toHaveProperty('error');
  });
}
