import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { openTestSite } from '@tests/fixtures/test-site';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

import {
  type BitcoinTx,
  WalletDefaultNetworkConfigurationIds,
  walletServers,
} from '@leather.io/models';

import { closeOnceAnswered, followRequests } from '../fixtures/close-once-answered';
import { connectSite } from '../fixtures/connected-site';
import { seeToEnd } from '../fixtures/see-to-end';
import { EndOfRequestSelectors } from '../selectors/requests.selectors';
import { SendCryptoAssetSelectors } from '../selectors/send.selectors';
import { esploraNotFound, esploraTransaction, sentTransaction } from '../unit/esplora-tx-fetch';
import { onBuiltIn } from '../unit/sent-on';
import { mockNothingSpent } from './mock-nothing-spent';
import { type AddressCoinMock, mockEsploraAddressCoins } from './mock-utxos';

/**
 * A test account whose plain sends can be followed to the last sat: its coins,
 * the ords' answers for them and the fee rates are answered by routes, and the
 * transactions it posts are kept.
 */

/** The test account's native segwit (payment) address. */
export const PAYMENT_ADDRESS = 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq';
export const RECIPIENT = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

interface PlainSendCoin extends AddressCoinMock {
  /** The coin carries an inscription. */
  inscribed: boolean;
  /** How many inscriptions an inscribed coin carries: one, when left out. */
  inscriptionCount?: number;
  /** The coin is the output of a mint and carries its cat. */
  hasCat?: boolean;
  /** The input of an unconfirmed transaction that spends the coin; unspent without one. */
  spentBy?: { txid: string; vin: number };
}

/** The transaction output a coin is, as the network lists it. */
function outputOf({ address, value }: Pick<PlainSendCoin, 'address' | 'value'>) {
  const script = btc.OutScript.encode(btc.Address().decode(address));
  return { scriptpubkey: bytesToHex(script), scriptpubkey_address: address, value };
}

/**
 * A coin on the payment address, the output of a transaction whose txid fits it;
 * coins with another `tag`, a hex byte, come from other transactions.
 */
export function paymentCoin(tag: string, value: number, inscribed = false): PlainSendCoin {
  return { ...coinAt(PAYMENT_ADDRESS, tag, value), inscribed };
}

/** A cat's coin on `address`, as its mint leaves it: 546 sats, and the txid is the cat's id. */
export function catCoin(tag: string, address: string): PlainSendCoin {
  return { ...coinAt(address, tag, 546), hasCat: true };
}

/** A coin on `address`, common sats alone; see `paymentCoin`. */
export function coinAt(address: string, tag: string, value: number): PlainSendCoin {
  return {
    txid: sentTransaction(tag.repeat(32), [outputOf({ address, value })]),
    vout: 0,
    value,
    height: 850_000,
    address,
    inscribed: false,
  };
}

/** The wallet knows that it signed for `coins` before. */
export function noteSignedBefore(page: Page, coins: PlainSendCoin[]) {
  return page.evaluate(
    async ({ outpoints, network, sentOn, earlier }) => {
      const note = { network, sentOn: [sentOn], notes: [], answer: null, freedFrom: [earlier] };
      await chrome.storage.session.set({
        'cat21:spent-coins': Object.fromEntries(outpoints.map(outpoint => [outpoint, note])),
      });
    },
    {
      outpoints: coins.map(({ txid, vout }) => `${txid}:${vout}`),
      ...onBuiltIn(WalletDefaultNetworkConfigurationIds.mainnet),
      earlier: 'b2'.repeat(32),
    }
  );
}

/** The origins of a content index on every network that has one. */
function originsOf(purpose: 'ord' | 'cat21-ord') {
  return walletServers.filter(server => server.purpose === purpose).map(server => server.url);
}
const catIndexes = originsOf('cat21-ord');
const contentIndexes = [...originsOf('ord'), ...catIndexes];

function isOrdOutputLookup(url: URL) {
  return contentIndexes.includes(url.origin) && url.pathname.startsWith('/output/');
}

const firstSatOfBlock814800 = 1_953_000_000_000_000;
/** The subsidy of each block from 630 000 to 839 999. */
const satsPerBlock = 625_000_000;
/** They have rare palindromes, such as 1953359119533591. The next such block is after 816 499. */
const blocksWithPalindromes = [815_374, 815_518];

/**
 * Common sats: from the sat 1 000 of block 814 800 on, and where a coin holds more than the rest of
 * a block, from the sat 1 000 of each block after it. So no range has the first sat of a block,
 * which is a rare one.
 */
function commonSatRanges(value: number) {
  const ranges: [from: number, to: number][] = [];
  let left = value;
  for (let block = 814_800; left > 0; block++) {
    if (blocksWithPalindromes.includes(block)) continue;
    const start = firstSatOfBlock814800 + (block - 814_800) * satsPerBlock;
    const from = start + 1_000;
    const to = Math.min(from + left, start + satsPerBlock);
    ranges.push([from, to]);
    left -= to - from;
  }
  return ranges;
}

/** Both ords' answers for `coins`; a read of any other output is left to the next route. */
export async function mockOrdOutputs(context: BrowserContext, coins: PlainSendCoin[]) {
  await context.route(isOrdOutputLookup, route => {
    const url = new URL(route.request().url());
    const outpoint = decodeURIComponent(url.pathname.slice('/output/'.length));
    const coin = coins.find(c => `${c.txid}:${c.vout}` === outpoint);
    if (!coin) return route.fallback();
    const answer = {
      address: coin.address,
      indexed: true,
      // ord looks into the mempool too.
      spent: coin.spentBy !== undefined,
      value: coin.value,
      sat_ranges: commonSatRanges(coin.value),
    };
    if (catIndexes.includes(url.origin)) {
      return route.fulfill({
        json: { ...answer, cats: coin.hasCat ? [`${coin.txid}i0`] : [], runes: null },
      });
    }
    const count = coin.inscribed ? (coin.inscriptionCount ?? 1) : 0;
    const inscriptions = Array.from({ length: count }, (_, index) => `${coin.txid}i${index}`);
    return route.fulfill({ json: { ...answer, inscriptions, runes: {} } });
  });
}

/** The ords' answers for `coins`: common sats, no cat, and an inscription where a coin has one. */
export async function mockCoinContents(context: BrowserContext, coins: PlainSendCoin[]) {
  await context.route(isOrdOutputLookup, route =>
    route.fulfill({ status: 404, body: 'unknown output' })
  );
  await mockOrdOutputs(context, coins);
  // The read of a cat's coin asks the bitcoin API whether the coin is spent.
  await context.route('**/api/tx/*/outspend/*', route => {
    const [vout, , txid] = new URL(route.request().url()).pathname.split('/').reverse();
    const coin = coins.find(c => c.txid === txid && String(c.vout) === vout);
    if (!coin) return route.fallback();
    if (coin.spentBy === undefined) return route.fulfill({ json: { spent: false } });
    return route.fulfill({
      json: { spent: true, ...coin.spentBy, status: { confirmed: false } },
    });
  });
}

/** `addresses` hold what `txs` pay to them, common sats, and nothing else. */
export async function mockCoinsPaidBy(page: Page, txs: BitcoinTx[], addresses: string[]) {
  const coins = txs.flatMap(({ txid, vout, status }) =>
    vout.flatMap(({ scriptpubkey_address: address, value }, index) =>
      address && addresses.includes(address)
        ? [{ txid, vout: index, value, status, address, height: 0, inscribed: false }]
        : []
    )
  );
  for (const address of addresses) {
    await page.route(`**/api.ordpool.space/api/address/${address}/utxo`, route =>
      route.fulfill({ json: coins.filter(coin => coin.address === address) })
    );
  }
  await mockCoinContents(page.context(), coins);
}

/** Collects the transactions the wallet posts, each answered with its id, which `taken` gets. */
export async function keepPosted(context: BrowserContext, taken = new Set<string>()) {
  const sent: string[] = [];
  await context.route('**/api/tx', async route => {
    const hex = route.request().postData() ?? '';
    sent.push(hex);
    const { id } = btc.Transaction.fromRaw(hexToBytes(hex));
    taken.add(id);
    await route.fulfill({ body: id });
  });
  return sent;
}

/**
 * Answers the account's reads from `coins` and collects what it posts. `coins`
 * is read on every request, so a spec can change it while the wallet is open.
 */
export async function mockPlainSendAccount(context: BrowserContext, coins: PlainSendCoin[]) {
  followRequests(context);
  await mockEsploraAddressCoins(context, coins);
  await context.route('**/v1/fees/precise', route => route.fulfill({ json: preciseFeesFixture() }));
  await mockCoinContents(context, coins);
  const taken = new Set<string>();
  await mockNothingSpent(
    context,
    txid => taken.has(txid) || coins.some(coin => coin.txid === txid)
  );
  // Approving a site's request reads each coin's transaction from the network.
  await context.route('**/api/tx/*', route => {
    const txid = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    const coin = coins.find(c => c.txid === txid);
    if (!coin) return route.fulfill(esploraNotFound);
    return route.fulfill({ json: esploraTransaction(txid, [outputOf(coin)]) });
  });
  return keepPosted(context, taken);
}

/**
 * A window the extension opens can send its first requests before the routes
 * reach it. No host has a name in the test browser, so such a read ends without
 * an answer, the window says so, and the person presses "Try again". Any other
 * failed read stays on the screen.
 */
async function readAgainWhenUnrouted(popup: Page) {
  const retry = popup.getByTestId(SendCryptoAssetSelectors.BtcBalanceRetry);
  await popup.addLocatorHandler(
    retry,
    async () => {
      const messages = (await popup.consoleMessages()).map(message => message.text());
      if (!messages.some(text => text.includes('net::ERR_NAME_NOT_RESOLVED')))
        throw new Error('the coins could not be read although every request had its route');
      await retry.click();
    },
    { times: 1 }
  );
}

/**
 * A site asks for a send of `amountSats`, to `RECIPIENT` on mainnet unless told
 * otherwise. The request's window does not close itself: `close` ends it once its
 * requests have their answers, and gives what the site hears. An answer still under way when a test ends
 * makes the test fail, so every test ends with one that has arrived.
 */
export async function openSendRequest(
  context: BrowserContext,
  site: Page,
  amountSats: number,
  { recipient, network } = { recipient: RECIPIENT, network: 'mainnet' }
) {
  await connectSite(context);
  await openTestSite(site);
  const popupOpened = context.waitForEvent('page');
  const request = JSON.stringify({
    recipients: [{ address: recipient, amount: String(amountSats) }],
    network,
  });
  const answer = site.evaluate(
    `window.LeatherProvider.request('sendTransfer', ${request}).catch(error => error)`
  );
  const popup = await popupOpened;
  await popup.evaluate(() => {
    window.close = () => undefined;
  });
  await readAgainWhenUnrouted(popup);
  return {
    popup,
    approve: popup.getByRole('button', { name: 'Approve' }),
    /** "Approve" waits until the whole request was seen. */
    seeToEnd: () => seeToEnd(popup, EndOfRequestSelectors.SendTransfer),
    answer,
    async close() {
      await closeOnceAnswered(popup);
      return await answer;
    },
  };
}

/** A posted transaction: its inputs as outpoints and its outputs. */
export function readTransaction(hex: string) {
  const tx = btc.Transaction.fromRaw(hexToBytes(hex));
  const inputs = Array.from({ length: tx.inputsLength }, (_, i) => {
    const { txid, index } = tx.getInput(i);
    if (!txid) throw new Error(`Input ${i} names no transaction`);
    return `${Buffer.from(txid).toString('hex')}:${index}`;
  });
  const outputs = Array.from({ length: tx.outputsLength }, (_, i) => ({
    address: tx.getOutputAddress(i),
    sats: Number(tx.getOutput(i).amount),
  }));
  return { txid: tx.id, vsize: tx.vsize, inputs, outputs };
}

/** The one transaction an account posted, once it has. */
export async function readOnlyPosted(sent: string[]) {
  await expect.poll(() => sent.length).toBe(1);
  return readTransaction(sent[0]);
}

/** What a posted transaction pays: its inputs, valued from `coins`, minus its outputs. */
export function paidFee(hex: string, coins: PlainSendCoin[]) {
  const { inputs, outputs } = readTransaction(hex);
  const inputSats = inputs.reduce((total, input) => {
    const coin = coins.find(c => `${c.txid}:${c.vout}` === input);
    if (!coin) throw new Error(`Input ${input} is not a coin of the account`);
    return total + coin.value;
  }, 0);
  return inputSats - outputs.reduce((total, output) => total + output.sats, 0);
}
