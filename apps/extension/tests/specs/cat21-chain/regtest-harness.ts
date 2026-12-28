import { hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, type Route } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { changeStoredState, expectRunningOn } from '@tests/fixtures/stored-state';
import { getTestSoftwareAccountDefaultWalletState } from '@tests/page-object-models/onboarding.page';
import { storedWalletId } from '@tests/stored-wallet-id';
import { execFileSync } from 'node:child_process';
import {
  type ClassifyOutpointOptions,
  Network,
  type RareSatOnCoin,
  cat21OrdKeyOfCat,
  catIdOfCat21OrdKey,
  classifyOutpoint,
  parseCatId,
} from 'ordpool-sdk/core';
import {
  chainStack,
  esploraUrl,
  fundCommonSats,
  ordStockUrl,
  ordUrl,
  stackUrl,
  waitForEsploraBlock,
  waitForRelay,
  waitForUtxoMatching,
} from 'ordpool-sdk/e2e';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

import { requireServerFor } from '@leather.io/models';

import { assertCommonSatsOnly } from './common-sats';

/**
 * A route can fire while the context is being torn down: the test body finished,
 * but an in-flight wallet fetch is still routing. The teardown then surfaces as
 * one of a few Playwright messages, all teardown noise rather than a test
 * failure: "Target page, context or browser has been closed" (from route.fetch /
 * route.fulfill), and "Response has been disposed" (when the fetched response is
 * disposed before `resp.text()` reads it). Swallow exactly those and rethrow
 * anything else. Wraps every handler below, the four-class scan issues an ord
 * fetch per funding candidate, so there are more in-flight requests at teardown.
 */
function isTeardownNoise(e: unknown): boolean {
  const message = (e as Error)?.message ?? '';
  return message.includes('has been closed') || message.includes('has been disposed');
}

export function ignoreClosedContext(
  handler: (route: Route) => Promise<void>
): (route: Route) => Promise<void> {
  return async route => {
    try {
      await handler(route);
    } catch (e) {
      if (!isTeardownNoise(e)) throw e;
    }
  };
}

/**
 * Chain-truth harness for the cat21-wallet real-button E2E suite.
 *
 * The wallet is driven through its OWN popup UI (Path 2) against a live
 * regtest chain: bitcoind mines and funds, rbitcoin serves the Esplora API
 * the wallet's Bitcoin client speaks, and cat21-ord (--index-cat21) is the
 * indexer we assert against. Nothing is mocked below the button click —
 * the wallet builds, signs, and broadcasts a real transaction.
 *
 * Stack (from ordpool-sdk/e2e, in a slot of its own that names its host ports):
 *   bitcoind   RPC (user/pass ordpool/ordpool)
 *   rbitcoin   Esplora HTTP
 *   cat21-ord  ord HTTP (cat-only index)
 *   ord-stock  ord HTTP (full ord: sats + runes, no cats)
 *
 * The full ord is required for EVERY funding-selecting flow, not just
 * the dirty-coin spec: the SDK core classifies every funding candidate against
 * both ords (four-class scan), so mint/transfer/bid/buy all read it. Bring it
 * up with the bootstrap's `--with-ord-stock` flag.
 *
 * How the wallet reaches regtest:
 *   - We switch its `currentNetworkId` to the built-in `regtest` config
 *     (mode='regtest', bitcoinUrl='http://localhost:3011'). That makes the
 *     keychain derive bcrt addresses AND makes the UTXO/broadcast clients
 *     resolve a real base URL.
 *   - Every wallet Bitcoin request is `http://localhost:3011/...`;
 *     interception forwards it to the stack's rbitcoin, or lets it pass when
 *     the stack listens at that very address.
 *   - cat21-ord, the full ord and the orderbook are the regtest rows of the
 *     wallet's table of servers; interception forwards each to the stack's.
 */

// Which stack this is comes from the environment of its slot (ordpool-sdk
// scripts/e2e-slots.mjs), read at each use so that listing the specs needs no
// stack: `esploraUrl()`, `ordUrl()` (cat21-ord), `ordStockUrl()` (the full ord,
// `--index-sats --index-runes`, the second `/output` source of the content scan)
// and the containers of `chainStack()`. Each throws when it is not named.
const MINER_WALLET = 'e2e-miner';
/**
 * Funds cat mints only. Specs send cats to miner addresses, so a miner coin
 * can carry a cat; a mint funded from one would put that cat on the new cat's
 * coin, on another sat, and the wallet refuses such a coin (cat-utxo-refused).
 * This wallet holds coins of common sats (the SDK's `fundCommonSats`) and the
 * change of its own mints, whose cat always takes output 0, so its coins carry
 * neither a cat nor a rare sat. It never holds a coinbase: a coinbase opens on
 * its block's first sat, an uncommon one, and a mint would put it under the cat.
 */
const MINTER_WALLET = 'e2e-cat-minter';
/** What the minter wallet is given at a time, enough for many mints. */
const MINTER_FUNDING_BTC = 0.1;
/** Left over for the fee of a mint when the minter wallet's balance is checked. */
const MINT_FEE_ROOM_BTC = 0.01;

/**
 * The harness reads the regtest indexes with the content-scan setting the
 * extension under test was built with (`CAT21_REGTEST_RARE_PALINDROMES`, read
 * by `contentIndexEndpoints`), so its waits agree with the wallet's own scan.
 * A lane that sets it must set it for the build step and the test step alike.
 */
const regtestScan: ClassifyOutpointOptions['contentScan'] = {
  network: Network.Regtest,
  rarePalindromes: process.env.CAT21_REGTEST_RARE_PALINDROMES === 'on' ? 'on' : 'off',
};
/**
 * The REAL CAT-21 orderbook backend (cat21-indexer) running locally against the
 * regtest chain (BACKEND_NETWORK=regtest, ORD_API_URL -> local cat21-ord,
 * MariaDB), on the slot's `E2E_APP_BACKEND_PORT`. The create-ask flow publishes a
 * real ask here, no stub.
 */
function orderbookUrl(): string {
  return stackUrl('appBackend');
}

/** The built-in regtest network (mode='regtest', so bcrt address derivation). */
export const REGTEST_NETWORK_ID = 'regtest';
/** Host of every wallet Bitcoin request on regtest. */
const WALLET_BITCOIN_HOST = new URL(requireServerFor('bitcoin-api', 'regtest')).host;
const WALLET_CAT21_ORD = requireServerFor('cat21-ord', 'regtest');
const WALLET_ORD = requireServerFor('ord', 'regtest');
const WALLET_ORDERBOOK = requireServerFor('orderbook', 'regtest');

// ── bitcoind control (docker exec bitcoin-cli) ──────────────────────────────

function bitcoinCli(args: string[], wallet?: string): string {
  const base = [
    'exec',
    chainStack().containers.bitcoind,
    'bitcoin-cli',
    '-regtest',
    '-rpcuser=ordpool',
    '-rpcpassword=ordpool',
  ];
  const walletArg = wallet ? [`-rpcwallet=${wallet}`] : [];
  return execFileSync('docker', [...base, ...walletArg, ...args], {
    encoding: 'utf8',
  }).trim();
}

/** Idempotent: create (or load) the miner wallet used to mine + fund. */
export function ensureMinerWallet(): void {
  try {
    bitcoinCli(['createwallet', MINER_WALLET]);
  } catch {
    // Already exists on disk — load it (also idempotent-ish; ignore "already loaded").
    try {
      bitcoinCli(['loadwallet', MINER_WALLET]);
    } catch {
      /* already loaded */
    }
  }
}

export function minerNewAddress(): string {
  ensureMinerWallet();
  return bitcoinCli(['getnewaddress'], MINER_WALLET);
}

/** A fresh regtest address controlled by the miner wallet (transfer recipient). */
export function newRegtestAddress(kind: 'bech32' | 'bech32m' = 'bech32m'): string {
  ensureMinerWallet();
  return bitcoinCli(['getnewaddress', '', kind], MINER_WALLET);
}

/**
 * Create a CAT-21 cat at `address` by broadcasting a real `nLockTime=21`
 * transaction (output 0 = the cat; change forced to position 1). This mints a
 * cat OWNED by an address the wallet controls, so transfer/bid flows have a
 * cat to act on without first driving the mint UI. Mirrors how an external
 * minter (or ord) would create a cat. Funded from the minter wallet
 * (`MINTER_WALLET`), so the new cat's coin carries no other cat and no rare
 * sat; both indexes are asked, and a coin with a rare sat fails here. A cat on
 * a coin with a rare sat comes from the SDK's `seedCatCoin` with `rareSatAt`.
 * Returns the mint txid, which is the cat's id.
 */
export async function mintCatViaRawTx(address: string, amountBtc = 0.00005): Promise<string> {
  await ensureMinterFunds(amountBtc);
  const raw = bitcoinCli(
    ['createrawtransaction', '[]', JSON.stringify([{ [address]: amountBtc }]), '21'],
    MINTER_WALLET
  );
  const funded = hexField(
    bitcoinCli(
      ['-named', 'fundrawtransaction', `hexstring=${raw}`, 'options={"changePosition":1}'],
      MINTER_WALLET
    )
  );
  const signed = hexField(bitcoinCli(['signrawtransactionwithwallet', funded], MINTER_WALLET));
  const txid = bitcoinCli(['sendrawtransaction', signed]);
  mine(1);
  await expectCatOnCommonSats(txid);
  return txid;
}

/**
 * Reads the cat coin `<txid>:0` once both indexes have it and fails when it
 * carries a rare sat (`assertCommonSatsOnly`): the wallet asks for a tick
 * before such a coin leaves, so a test about anything else would stop there.
 */
async function expectCatOnCommonSats(txid: string): Promise<void> {
  await getCatIdAtOutput(txid, 0);
  assertCommonSatsOnly(
    await classifyOutpoint(`${txid}:0`, {
      ordApiUrl: ordStockUrl(),
      cat21OrdApiUrl: ordUrl(),
      contentScan: regtestScan,
      catNumbers: false,
    })
  );
}

/**
 * Create or load the minter wallet and see that it can pay for a mint of
 * `amountBtc`, from coins of common sats only. The miner wallet gets its funds
 * too, because it pays the fee when a helper moves the cat on.
 */
async function ensureMinterFunds(amountBtc: number): Promise<void> {
  ensureSpendableMinerFunds();
  try {
    bitcoinCli(['createwallet', MINTER_WALLET]);
  } catch {
    try {
      bitcoinCli(['loadwallet', MINTER_WALLET]);
    } catch {
      /* already loaded */
    }
  }
  const balance = Number(bitcoinCli(['getbalance'], MINTER_WALLET));
  if (balance >= amountBtc + MINT_FEE_ROOM_BTC) return;
  await fundCommonSats(bitcoinCli(['getnewaddress'], MINTER_WALLET), MINTER_FUNDING_BTC);
}

/**
 * Spend miner-owned coins (`inputs`, in this order) into ONE output to
 * `address` worth `amountBtc`, with `lockTime`; the miner wallet adds a fee
 * coin after them and puts its change at position 1. Input order is the sat
 * order of output 0 (ordinal theory: first in, first out), so the first input's
 * first sat is output 0's offset 0. Returns the txid.
 */
function spendIntoOneOutput(
  inputs: { txid: string; vout: number }[],
  address: string,
  amountBtc: number,
  lockTime: number
): string {
  const raw = bitcoinCli(
    [
      'createrawtransaction',
      JSON.stringify(inputs),
      JSON.stringify([{ [address]: amountBtc }]),
      String(lockTime),
    ],
    MINER_WALLET
  );
  const funded = hexField(
    bitcoinCli(
      ['-named', 'fundrawtransaction', `hexstring=${raw}`, 'options={"changePosition":1}'],
      MINER_WALLET
    )
  );
  const signed = hexField(bitcoinCli(['signrawtransactionwithwallet', funded], MINER_WALLET));
  const txid = bitcoinCli(['sendrawtransaction', signed]);
  mine(1);
  return txid;
}

/** The `hex` field of a bitcoin-cli JSON answer (fundrawtransaction, signrawtransactionwithwallet). */
function hexField(answer: string): string {
  const parsed: unknown = JSON.parse(answer);
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'hex' in parsed &&
    typeof parsed.hex === 'string'
  ) {
    return parsed.hex;
  }
  throw new Error(`bitcoin-cli answer has no hex field: ${answer}`);
}

/**
 * A cat and its bonus cat on ONE sat, at `address`: cat A is minted to a miner
 * address, then moved to `address` by an nLockTime=21 transaction. That move is
 * itself a CAT-21 mint, and its cat (B) is born on output 0, offset 0: the sat
 * cat A already sits on, as every cat21-wallet transfer does it. The coin is
 * `<moveTxid>:0`; cat A's id is `firstMintTxid`, cat B's `moveTxid`.
 */
export async function catWithBonusCatOnOneSat(address: string): Promise<{
  firstMintTxid: string;
  moveTxid: string;
}> {
  const amountBtc = 0.00005;
  const firstMintTxid = await mintCatViaRawTx(newRegtestAddress('bech32m'), amountBtc);
  const moveTxid = spendIntoOneOutput([{ txid: firstMintTxid, vout: 0 }], address, amountBtc, 21);
  await expectCatOnCommonSats(moveTxid);
  return { firstMintTxid, moveTxid };
}

/**
 * Two cats on two sats of ONE coin at `address`: cats A and C are minted to
 * miner addresses, then merged into one output by a lockTime 0 transaction (no
 * new cat). Cat A rides offset 0, cat C the first sat after cat A's coin.
 * The coin is `<mergeTxid>:0`.
 */
export async function twoCatsOnTwoSats(address: string): Promise<{
  firstMintTxid: string;
  secondMintTxid: string;
  mergeTxid: string;
}> {
  const amountBtc = 0.00005;
  const firstMintTxid = await mintCatViaRawTx(newRegtestAddress('bech32m'), amountBtc);
  const secondMintTxid = await mintCatViaRawTx(newRegtestAddress('bech32m'), amountBtc);
  const mergeTxid = spendIntoOneOutput(
    [
      { txid: firstMintTxid, vout: 0 },
      { txid: secondMintTxid, vout: 0 },
    ],
    address,
    amountBtc * 2,
    0
  );
  await expectCatOnCommonSats(mergeTxid);
  return { firstMintTxid, secondMintTxid, mergeTxid };
}

/**
 * An unconfirmed child of `parentTxid`: the miner wallet spends output `vout`
 * of it (an output paying a miner address) together with coins of its own, at
 * `feeRate` sat/vB with nLockTime `locktime` (21 mints a cat), and broadcasts
 * without mining. Returns the child's txid. The parent may have been sent through
 * rbitcoin, so bitcoind is asked once it has it.
 */
export function spendUnconfirmedOutput(
  parentTxid: string,
  vout: number,
  feeRate: number,
  locktime = 0
): string {
  waitForRelay();
  const raw = bitcoinCli(
    [
      'createrawtransaction',
      JSON.stringify([{ txid: parentTxid, vout }]),
      JSON.stringify([{ [newRegtestAddress('bech32')]: 0.00001 }]),
      String(locktime),
    ],
    MINER_WALLET
  );
  const funded = hexField(
    bitcoinCli(
      [
        '-named',
        'fundrawtransaction',
        `hexstring=${raw}`,
        `options={"changePosition":1,"fee_rate":${feeRate}}`,
      ],
      MINER_WALLET
    )
  );
  const signed = hexField(bitcoinCli(['signrawtransactionwithwallet', funded], MINER_WALLET));
  return bitcoinCli(['sendrawtransaction', signed]);
}

/**
 * Wait until the full ord (`ordStockUrl`) has indexed the output. A cat move
 * reads the cat's coin from both indexes (`inspectCatUtxoViaOrd`) and refuses a
 * coin either has not indexed yet as unknown content, so a spec that moves a
 * cat waits for both.
 */
export async function waitOrdStockIndexed(
  txid: string,
  vout: number,
  timeoutMs = 60_000
): Promise<void> {
  const url = `${ordStockUrl()}/output/${txid}:${vout}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const out = await fetchJson<{ indexed?: boolean }>(url);
      if (out.indexed) return;
    } catch {
      /* not indexed yet; retry */
    }
    if (Date.now() > deadline) {
      throw new Error(`the full ord did not index ${txid}:${vout} within ${timeoutMs}ms`);
    }
    await sleep(1000);
  }
}

/**
 * Wait for cat21-ord to list a cat on the output and for the full ord to index
 * it (see `waitOrdStockIndexed`), then return the cat's id (its mint txid).
 * cat21-ord lists the cat by its key `<txid>i0`; the harness converts.
 */
export async function getCatIdAtOutput(txid: string, vout: number): Promise<string> {
  const out = await waitForCatAtOutput(txid, vout);
  await waitOrdStockIndexed(txid, vout);
  return catIdOfCat21OrdKey(out.cats[0]);
}

/**
 * cat21-ord's key for the cat `catId` (`<txid>i0`), as its `/output` lists the
 * cats; for a spec that checks cat21-ord's own answer.
 */
export function cat21OrdKeyOf(catId: string): string {
  return cat21OrdKeyOfCat(parseCatId(catId));
}

export function blockHeight(): number {
  return Number(bitcoinCli(['getblockcount']));
}

/** The transaction that pays the miner of the block at `height`, its fees included. */
export function coinbaseTxidAt(height: number): string {
  const hash = bitcoinCli(['getblockhash', String(height)]);
  const [coinbase] = parseJson<{ tx: string[] }>(bitcoinCli(['getblock', hash])).tx;
  return coinbase;
}

/**
 * Mine `n` blocks to a fresh miner address, returning the new height. rbitcoin
 * answers a broadcast from its own mempool and hands the transaction to bitcoind
 * afterwards, so the block waits until bitcoind has everything rbitcoin took.
 */
export function mine(n: number): number {
  waitForRelay();
  const addr = minerNewAddress();
  bitcoinCli(['generatetoaddress', String(n), addr]);
  return blockHeight();
}

/**
 * Ensure the miner wallet has mature spendable coins. Coinbase matures
 * after 100 confirmations, so on a fresh chain we mine 101 blocks once.
 * Idempotent: re-mines only enough to keep a spendable balance.
 */
export function ensureSpendableMinerFunds(): void {
  ensureMinerWallet();
  const balance = Number(bitcoinCli(['getbalance'], MINER_WALLET));
  if (balance <= 0) {
    const addr = minerNewAddress();
    waitForRelay();
    bitcoinCli(['generatetoaddress', '101', addr]);
  }
}

/**
 * Send `amountBtc` to `address` from the miner wallet and confirm it in a
 * block. Returns the funding txid.
 */
export function fundAddress(address: string, amountBtc: number): string {
  ensureSpendableMinerFunds();
  const txid = bitcoinCli(['sendtoaddress', address, amountBtc.toFixed(8)], MINER_WALLET);
  mine(1);
  return txid;
}

/** Sends `amountBtc` to `address` from the miner and leaves it in the mempool. Returns the txid. */
export function fundAddressUnconfirmed(address: string, amountBtc: number): string {
  ensureSpendableMinerFunds();
  return bitcoinCli(['sendtoaddress', address, amountBtc.toFixed(8)], MINER_WALLET);
}

// ── esplora / cat21-ord polling (node-side fetch, not through the wallet) ───

const refusalTextLimit = 500;

/**
 * What a server that refused a read answered, with the start of its text: the
 * status alone rarely names the failure.
 */
async function refusedRead(url: string, resp: Response): Promise<Error> {
  const text = await resp.text();
  return new Error(`GET ${url} -> HTTP ${resp.status}: ${text.slice(0, refusalTextLimit)}`);
}

async function fetchText(url: string): Promise<string> {
  // `Accept: application/json` is load-bearing for cat21-ord: without it ord
  // serves HTML. The Esplora server ignores the header and returns JSON regardless.
  const resp = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!resp.ok) throw await refusedRead(url, resp);
  return await resp.text();
}

function parseJson<T>(text: string): T {
  return JSON.parse(text) as T;
}

async function fetchJson<T>(url: string): Promise<T> {
  return parseJson<T>(await fetchText(url));
}

/**
 * Poll until the Esplora server serves bitcoind's tip: its height and the tip block's
 * transactions (the SDK's `waitForEsploraBlock`, which names what is still
 * missing on timeout). Address history is indexed after that, so address
 * reads keep their own waits (`waitForUtxoAt`).
 */
export async function waitEsploraSynced(timeoutMs = 60_000): Promise<void> {
  const height = blockHeight();
  const blockHash = bitcoinCli(['getblockhash', String(height)]);
  await waitForEsploraBlock({ esploraUrl: esploraUrl(), height, blockHash, timeoutMs });
}

export interface EsploraTx {
  txid: string;
  locktime: number;
  vin: { txid: string; vout: number }[];
  vout: { scriptpubkey?: string; scriptpubkey_address?: string; value: number }[];
  status: { confirmed: boolean; block_height?: number };
  /** Fee paid, in sats. */
  fee: number;
  weight: number;
}

/**
 * The transaction as the Esplora server has it. One that reached the server
 * only through a block (sendtoaddress, then mine) is served once it has
 * written that block's transactions, which `waitEsploraSynced` waits for; a
 * 404 is still waited out until `timeoutMs` as a guard, any other status
 * fails at once.
 */
export async function getEsploraTx(txid: string, timeoutMs = 30_000): Promise<EsploraTx> {
  const url = `${esploraUrl()}/tx/${txid}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const resp = await fetch(url, { headers: { Accept: 'application/json' } });
    if (resp.ok) return parseJson<EsploraTx>(await resp.text());
    if (resp.status !== 404) throw await refusedRead(url, resp);
    if (Date.now() > deadline) {
      throw new Error(
        `the Esplora server does not serve tx ${txid} after ${timeoutMs}ms (last GET ${url} -> 404)`
      );
    }
    await sleep(500);
  }
}

/** Posts a raw transaction to the Esplora server; its status and body, a refusal by the node included. */
export async function postRawTx(rawHex: string): Promise<{ status: number; body: string }> {
  const resp = await fetch(`${esploraUrl()}/tx`, { method: 'POST', body: rawHex });
  return { status: resp.status, body: (await resp.text()).trim() };
}

/** The lowest fee rate the node relays (`minrelaytxfee`), in sats per 1000 vbytes. */
export function nodeRelayMinimumSatPerKvb(): number {
  const info: { minrelaytxfee: number } = JSON.parse(bitcoinCli(['getmempoolinfo']));
  return Math.round(info.minrelaytxfee * 1e8);
}

/** The node's answer for a transaction it only checks: its own vsize, and why it refuses it. */
export interface MempoolVerdict {
  allowed: boolean;
  vsize?: number;
  'reject-reason'?: string;
}

/**
 * Asks the node whether its mempool would take the transaction, without sending
 * it, once it has everything rbitcoin took.
 */
export function askMempool(rawHex: string): MempoolVerdict {
  waitForRelay();
  const [verdict]: MempoolVerdict[] = JSON.parse(
    bitcoinCli(['testmempoolaccept', JSON.stringify([rawHex])])
  );
  return verdict;
}

export interface EsploraUtxo {
  txid: string;
  vout: number;
  value: number;
  status: { confirmed: boolean };
}

/** The Esplora server's answer for who spends an output: unspent, or the spending txid. */
export interface EsploraOutspend {
  spent: boolean;
  txid?: string;
  status?: { confirmed: boolean };
}

export async function getEsploraOutspend(txid: string, vout: number): Promise<EsploraOutspend> {
  return fetchJson<EsploraOutspend>(`${esploraUrl()}/tx/${txid}/outspend/${vout}`);
}

/** Stock ord's answer for an output: its HTTP status and whether it calls the output spent. */
export async function getStockOrdOutputSpent(
  outpoint: string
): Promise<{ status: number; spent: unknown }> {
  const resp = await fetch(`${ordStockUrl()}/output/${outpoint}`, {
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) return { status: resp.status, spent: null };
  const body: unknown = await resp.json();
  const spent = typeof body === 'object' && body !== null && 'spent' in body ? body.spent : null;
  return { status: resp.status, spent };
}

export async function getAddressUtxos(address: string): Promise<EsploraUtxo[]> {
  return fetchJson<EsploraUtxo[]>(`${esploraUrl()}/address/${address}/utxo`);
}

/** Poll the Esplora server until a confirmed UTXO of at least `minValue` sats exists at `address`. */
export async function waitForUtxoAt(
  address: string,
  minValue = 1,
  timeoutMs = 60_000
): Promise<EsploraUtxo> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const utxos = await getAddressUtxos(address);
      const hit = utxos.find(u => u.status.confirmed && u.value >= minValue);
      if (hit) return hit;
    } catch {
      /* retry */
    }
    if (Date.now() > deadline) {
      throw new Error(`no confirmed UTXO >= ${minValue} at ${address} within ${timeoutMs}ms`);
    }
    await sleep(500);
  }
}

export interface Cat21OrdOutput {
  // cat21-ord re-emits ord's `inscriptions` array as `cats`; each entry is
  // an inscription-id string (`<64hex>i<n>`). Non-empty ⇒ the output carries
  // at least one cat.
  cats: string[];
  indexed: boolean;
  // The address currently holding the output (the cat's owner after a move).
  address?: string;
}

/**
 * Poll cat21-ord until it has indexed a given output at all (`indexed:true`),
 * regardless of whether it carries a cat. The mint's `classifyOutpoint`
 * content-scan queries cat21-ord for each funding UTXO, so the funding
 * output must be indexed before the wallet can select it.
 */
export async function waitOutputIndexed(
  txid: string,
  vout: number,
  timeoutMs = 60_000
): Promise<void> {
  const url = `${ordUrl()}/output/${txid}:${vout}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const out = await fetchJson<Cat21OrdOutput>(url);
      if (out.indexed) return;
    } catch {
      /* not indexed yet; retry */
    }
    if (Date.now() > deadline) {
      throw new Error(`cat21-ord did not index ${txid}:${vout} within ${timeoutMs}ms`);
    }
    await sleep(1000);
  }
}

/**
 * Poll the SDK's four-class classifier (via the local ords the wallet's funding
 * guard also reads) until `outpoint` reads dirty on `stableReads` CONSECUTIVE
 * checks. A seed helper confirms its asset is indexed on ITS side, but the
 * wallet's guard only excludes a coin once BOTH ords have the asset for the
 * guard's OWN read, and while ord-stock is still settling a block that read can
 * flip dirty for one probe and back to clean for the next. A single dirty read
 * would let the mint fire during that window and spend a genuinely dirty coin.
 * Requiring several consecutive dirty reads waits for ord-stock to settle
 * (hammering a synced ord-stock is 100% stable), so the guard's mint-time read
 * is deterministic — a wait on state, not a fixed sleep. Runs in the node test
 * process, so it hits the local ords directly (browser-context route rewrites
 * don't apply here).
 *
 * Not a production concern: mainnet ord.ordpool.space is always fully synced, so
 * this settling window exists only on a regtest ord indexing fresh blocks.
 */
export async function waitOutpointClassifiedDirty(
  outpoint: string,
  timeoutMs = 30_000,
  stableReads = 3
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let streak = 0;
  let last = 'no attempt';
  for (;;) {
    try {
      const c = await classifyOutpoint(outpoint, {
        ordApiUrl: ordStockUrl(),
        cat21OrdApiUrl: ordUrl(),
        contentScan: regtestScan,
      });
      if (!c.clean) {
        if (++streak >= stableReads) return;
      } else {
        streak = 0;
        last = 'classified clean';
      }
    } catch (e) {
      streak = 0;
      last = (e as Error).message;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `outpoint ${outpoint} never classified dirty ${stableReads}x in a row within ${timeoutMs}ms (last: ${last})`
      );
    }
    await sleep(400);
  }
}

/** What sits on a coin by its ids, so a failure names where an unexpected asset came from. */
function contentOf(c: Awaited<ReturnType<typeof classifyOutpoint>>): string {
  return JSON.stringify({
    cats: c.catIds,
    inscriptions: c.inscriptionIds,
    runes: Object.keys(c.runes ?? {}),
    rareSat: c.rareSat,
  });
}

/**
 * Clean counterpart of {@link waitOutpointClassifiedDirty}: wait until the merged
 * classify reads `outpoint` CLEAN (indexed, no assets) on `stableReads`
 * consecutive checks, so a preview run after it resolves `ready`, not the
 * `expert-required` a not-yet-indexed coin gives.
 */
export async function waitOutpointClassifiedClean(
  outpoint: string,
  timeoutMs = 30_000,
  stableReads = 3
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let streak = 0;
  let last = 'no attempt';
  for (;;) {
    try {
      const c = await classifyOutpoint(outpoint, {
        ordApiUrl: ordStockUrl(),
        cat21OrdApiUrl: ordUrl(),
        contentScan: regtestScan,
      });
      if (c.clean) {
        if (++streak >= stableReads) return;
      } else {
        streak = 0;
        last = c.indexed ? `classified dirty: ${contentOf(c)}` : 'not indexed yet';
      }
    } catch (e) {
      streak = 0;
      last = (e as Error).message;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `outpoint ${outpoint} never classified clean ${stableReads}x in a row within ${timeoutMs}ms (last: ${last})`
      );
    }
    await sleep(400);
  }
}

/**
 * The rare sat `outpoint` opens on (offset 0), as the indexes report it, or null
 * when that sat is plain. A seeded regtest coin often opens on a block's first
 * sat, which ord reads as `uncommon`; a spec builds its expectation from this
 * answer, never from a block number it assumes.
 */
export async function landingRareSatOf(outpoint: string): Promise<RareSatOnCoin | null> {
  const c = await classifyOutpoint(outpoint, {
    ordApiUrl: ordStockUrl(),
    cat21OrdApiUrl: ordUrl(),
    contentScan: regtestScan,
  });
  return c.rareSats.find(r => r.offset === 0) ?? null;
}

/**
 * Fund the address with one coin on common sats and wait until the Esplora server and ord
 * have indexed it clean; returns the coin's txid, vout and outpoint. A plain
 * `sendtoaddress` from the miner wallet can drop a coinbase's first sat (an
 * uncommon sat) or a cat a spec sent to a miner address onto the payment
 * output, which then reads dirty. The SDK's `fundCommonSats` sends from its own
 * wallet with the change first, so the input's first sats stay in the change.
 */
export async function fundCleanCoin(
  address: string,
  amountBtc: number
): Promise<{ txid: string; vout: number; outpoint: string }> {
  const before = new Set((await getAddressUtxos(address)).map(u => `${u.txid}:${u.vout}`));
  await fundCommonSats(address, amountBtc);
  const sats = Math.round(amountBtc * 1e8);
  // fundCommonSats waits for its own coin but returns no txid, so the new coin
  // is the one of this value that was not at the address before.
  const coin = await waitForUtxoMatching(
    address,
    u => u.value === sats && !before.has(`${u.txid}:${u.vout}`),
    `a new ${sats}-sat coin`
  );
  const outpoint = `${coin.txid}:${coin.vout}`;
  await waitOutputIndexed(coin.txid, coin.vout);
  await waitOutpointClassifiedClean(outpoint);
  return { txid: coin.txid, vout: coin.vout, outpoint };
}

/**
 * Poll cat21-ord's `/output/<txid>:<vout>` until it reports at least one
 * cat (i.e. the indexer has processed the block and recognized the mint).
 * This is the indexer-truth half of every proof.
 */
export async function waitForCatAtOutput(
  txid: string,
  vout: number,
  timeoutMs = 90_000
): Promise<Cat21OrdOutput> {
  const url = `${ordUrl()}/output/${txid}:${vout}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const out = await fetchJson<Cat21OrdOutput>(url);
      if (out.cats && out.cats.length > 0) return out;
    } catch {
      /* not indexed yet; retry */
    }
    if (Date.now() > deadline) {
      throw new Error(`cat21-ord reported no cat at ${txid}:${vout} within ${timeoutMs}ms`);
    }
    await sleep(1000);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export interface BackendAsk {
  catNumber: number;
  askSats: number;
  payTo: string;
  ordinalsAddress: string;
  catTxid: string;
  catVout: number;
  network: string;
}

/**
 * Read a cat's ask back from the REAL orderbook backend
 * (`GET /api/v1/asks/cat/:catNumber`). Returns null on 404 (no ask).
 * This is how a create-ask test proves the ask actually persisted in the
 * backend's database, not that a stub echoed it back.
 */
export async function getBackendAsk(catNumber: number): Promise<BackendAsk | null> {
  const resp = await fetch(`${orderbookUrl()}/api/v1/asks/cat/${catNumber}`, {
    headers: { Accept: 'application/json' },
  });
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`GET ask/cat/${catNumber} -> HTTP ${resp.status}`);
  return (await resp.json()) as BackendAsk;
}

/** Poll the real backend until it reports an ask for `catNumber`. */
export async function waitForBackendAsk(
  catNumber: number,
  timeoutMs = 30_000
): Promise<BackendAsk> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const ask = await getBackendAsk(catNumber).catch(() => null);
    if (ask) return ask;
    if (Date.now() > deadline) {
      throw new Error(`backend never reported an ask for cat #${catNumber} within ${timeoutMs}ms`);
    }
    await sleep(500);
  }
}

/** cat21-ord's cat number for the cat `catId` (its mint txid). */
export async function getCatNumber(catId: string): Promise<number> {
  const cat = await fetchJson<{ number: number }>(`${ordUrl()}/cat/${cat21OrdKeyOf(catId)}`);
  return cat.number;
}

/** Where an index places a sat or a cat: its satpoint, and the address and value of its coin. */
export interface IndexedPlace {
  /** `<txid>:<vout>:<offset>`. */
  satpoint: string | null;
  address: string | null;
  /** The value of the coin that holds it; null when the index does not say. */
  value: number | null;
}

/**
 * cat21-ord's own answer for the cat `catId`: `/cat/<key>` is its inscription
 * JSON (`satpoint`, `address`, `value`; ord-json-api mapping INS-15).
 */
export async function getCat21OrdCatPlace(catId: string): Promise<IndexedPlace> {
  const cat = await fetchJson<{
    satpoint?: string;
    address?: string | null;
    value?: number | null;
  }>(`${ordUrl()}/cat/${cat21OrdKeyOf(catId)}`);
  return { satpoint: cat.satpoint ?? null, address: cat.address ?? null, value: cat.value ?? null };
}

/**
 * Raw cat21-ord `/output/<outpoint>` JSON, unparsed. Feeds the cat-UTXO
 * protection proof: the spec parses this with the wallet's REAL `ordOutputSchema`
 * to prove the schema agrees with what a real cat21-ord actually emits (the
 * mainnet-gated probe is otherwise never exercised against real infra).
 */
export async function getOrdOutputByOutpoint(outpoint: string): Promise<unknown> {
  return fetchJson<unknown>(`${ordUrl()}/output/${outpoint}`);
}

export interface BackendBid {
  network: string;
  catTxid: string;
  catVout: number;
  bidSats: number;
  buyerOrdinalsAddress: string;
  buyerPaymentAddress: string;
  sellerPaymentAddress: string;
  psbtBase64: string;
}

/**
 * Poll the REAL orderbook backend until it reports at least one bid at the outpoint
 * (`GET /api/v1/bids/outpoint/:catTxid/:catVout` -> `BidDto[]`). Proves the
 * wallet's bid bid actually persisted in the backend, not a stub echo.
 */
export async function waitForBackendBids(
  catTxid: string,
  catVout: number,
  timeoutMs = 30_000
): Promise<BackendBid[]> {
  const url = `${orderbookUrl()}/api/v1/bids/outpoint/${catTxid}/${catVout}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const bids = await fetchJson<BackendBid[]>(url);
      if (bids.length > 0) return bids;
    } catch {
      /* retry */
    }
    if (Date.now() > deadline) {
      throw new Error(
        `backend never reported a bid for ${catTxid}:${catVout} within ${timeoutMs}ms`
      );
    }
    await sleep(500);
  }
}

// The Approve loop lives in its own module, so its spec runs without the regtest stack.
export { approveUntilBroadcast } from './approve-until-broadcast';

// ── wallet regtest wiring ───────────────────────────────────────────────────

/**
 * Broadcast capture: the route interceptor records the txid of every
 * transaction of the wallet's `POST /tx` that the Esplora server took, so the
 * spec can assert the exact transaction the wallet built, no guessing which
 * mempool entry is ours.
 */
export interface BroadcastCapture {
  txids: string[];
  lastRawHex: string | null;
  /**
   * Count of Esplora `/address/<a>/utxo` responses served to the wallet: a
   * signal that the account's UTXOs have been fetched at least once.
   */
  utxoResponses: number;
  /**
   * Bodies POSTed to the CAT-21 Orderbook, captured so a
   * create-ask test can find the published ask; the request itself goes
   * to the real regtest orderbook backend (`orderbookUrl`).
   */
  orderbookPosts: { path: string; body: string }[];
}

export function newCapture(): BroadcastCapture {
  return { txids: [], lastRawHex: null, utxoResponses: 0, orderbookPosts: [] };
}

/**
 * The txid of a transaction as it was sent. It is worked out here, not read from
 * the answer: the browser may have dropped the body of an answer it passed on.
 */
function txidOfRawTx(rawHex: string): string {
  return btc.Transaction.fromRaw(hexToBytes(rawHex), {
    allowUnknownInputs: true,
    allowUnknownOutputs: true,
    disableScriptCheck: true,
  }).id;
}

/**
 * Install the regtest route rewrites on the browser context:
 *   - localhost:3011 -> rbitcoin (wallet Bitcoin client)
 *   - localhost:8080 -> cat21-ord (wallet cat21-ord client)
 *   - localhost:8081 -> the full ord (wallet classify scan)
 *   - localhost:3333 -> the orderbook backend
 *   - the precise fee endpoint -> the SDK's captured answer (rbitcoin has no
 *     fee endpoint; the mint uses the form's rate)
 *
 * The interceptor proxies via `route.fetch` (server-side) and fulfils with
 * the fetched response, capturing the broadcast txid on the `POST /tx` path.
 * A Bitcoin request already addressed to the stack's rbitcoin goes on
 * untouched, so its answer is the server's own and has the server's address.
 */
export async function installRegtestRoutes(
  context: BrowserContext,
  capture: BroadcastCapture
): Promise<void> {
  // Wallet Bitcoin client (Esplora), forwarded to the stack at the same path.
  await context.route(
    url => url.host === WALLET_BITCOIN_HOST,
    ignoreClosedContext(async route => {
      const request = route.request();
      const { pathname, search } = new URL(request.url());
      const rawHex = request.method() === 'POST' && pathname === '/tx' ? request.postData() : null;
      if (rawHex !== null) capture.lastRawHex = rawHex;

      function record(isTaken: boolean) {
        if (rawHex !== null && isTaken) capture.txids.push(txidOfRawTx(rawHex));
        if (request.method() === 'GET' && /\/address\/[^/]+\/utxo$/.test(pathname)) {
          capture.utxoResponses += 1;
        }
      }

      if (new URL(esploraUrl()).host === WALLET_BITCOIN_HOST) {
        await route.continue();
        const answer = await request.response();
        // No answer: the request failed, so nothing was served and nothing was taken.
        if (answer) record(answer.ok());
        return;
      }
      const answer = await route.fetch({ url: `${esploraUrl()}${pathname}${search}` });
      const body = await answer.text();
      record(answer.ok());
      await route.fulfill({ response: answer, body });
    })
  );

  // cat21-ord client host rewrite.
  await context.route(
    url => url.origin === WALLET_CAT21_ORD,
    ignoreClosedContext(async route => {
      const target = route.request().url().replace(WALLET_CAT21_ORD, ordUrl());
      const resp = await route.fetch({ url: target });
      const bodyText = await resp.text();
      await route.fulfill({ response: resp, body: bodyText });
    })
  );

  // Full-ord host rewrite: the four-class funding-safety scan reads
  // inscriptions + runes + rare sats from the full ord. cat21-ord
  // (--index-cat21) cannot answer these, so every cat21 action that selects
  // funding hits this host per candidate; forward it to the stock ord.
  await context.route(
    url => url.origin === WALLET_ORD,
    ignoreClosedContext(async route => {
      const target = route.request().url().replace(WALLET_ORD, ordStockUrl());
      const resp = await route.fetch({ url: target });
      const bodyText = await resp.text();
      await route.fulfill({ response: resp, body: bodyText });
    })
  );

  // CAT-21 Orderbook: forward the wallet's requests to the REAL cat21-indexer
  // backend running locally against regtest. The ask POST (with its
  // BIP-322 session headers + body) is replayed verbatim; the backend verifies
  // the session, cross-checks cat ownership against the local cat21-ord, and
  // persists the ask in MariaDB. No stub.
  await context.route(
    url => url.origin === WALLET_ORDERBOOK,
    ignoreClosedContext(async route => {
      const req = route.request();
      const target = req.url().replace(WALLET_ORDERBOOK, orderbookUrl());
      if (req.method() === 'POST') {
        capture.orderbookPosts.push({
          path: new URL(req.url()).pathname,
          body: req.postData() ?? '',
        });
      }
      const resp = await route.fetch({ url: target });
      const bodyText = await resp.text();
      await route.fulfill({ response: resp, body: bodyText });
    })
  );

  // Fee rates: the wallet asks the network's bitcoin API for `/v1/fees/precise`,
  // which rbitcoin does not serve; the SDK's real capture of that endpoint
  // answers instead. Registered after the Esplora route, so it takes precedence.
  await context.route(
    url => url.pathname.endsWith('/v1/fees/precise'),
    ignoreClosedContext(async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(preciseFeesFixture()),
      });
    })
  );
}

/**
 * Switch the signed-in wallet to the built-in regtest network
 * (`REGTEST_NETWORK_ID`) by patching `currentNetworkId` in the
 * persisted redux root while no page of the wallet is open, then loading it so
 * redux-persist rehydrates. Fails when the wallet then runs on another network. The
 * networks selector merges `defaultNetworksKeyedById`, so the id resolves to
 * the built-in config without adding a custom entity.
 */
export async function switchToRegtestNetwork(page: Page, extensionId: string): Promise<void> {
  await changeStoredState(page, extensionId, stored => ({
    ...stored,
    networks: { ...stored.networks, currentNetworkId: REGTEST_NETWORK_ID },
  }));
  await expectRunningOn(page, REGTEST_NETWORK_ID);
}

/**
 * Seed the signed-in wallet state ALREADY on regtest. Used when a test wants
 * the wallet to boot straight onto regtest (avoids a mainnet render pass).
 */
export function regtestWalletState(): object {
  const state = getTestSoftwareAccountDefaultWalletState() as {
    networks: { ids: string[]; entities: object; currentNetworkId: string };
  };
  return {
    ...state,
    networks: { ...state.networks, currentNetworkId: REGTEST_NETWORK_ID },
  };
}

/**
 * Stash a Cat21 request in `chrome.storage.session` under the key the confirm
 * route reads (`cat21-request-<id>`), for the stored wallet, the same way the NMH popup relay does
 * for Path 3. The route is then reached with `?cat21RequestId=<id>`. With an
 * intent `mode` other than `'autonomous'` the route does NOT auto-confirm, so
 * the test clicks the real Approve button (a manual confirmation reached via
 * the MCP transport). Requires an extension page to be loaded (chrome.* APIs).
 */
export async function stashCat21Request(
  page: Page,
  requestId: string,
  intent: unknown,
  transport = 'mcp-nmh'
): Promise<void> {
  await page.evaluate(({ key, value }) => chrome.storage.session.set({ [key]: value }), {
    key: `cat21-request-${requestId}`,
    value: { intent, transport, walletId: await storedWalletId(page) },
  });
}

/**
 * Open the confirm route for a stashed request in a NEW page, the way the NMH
 * relay opens a fresh popup window for it, and return that page. The route
 * loads exactly once.
 *
 * Never open it with `goto` plus `reload`: an autonomous request auto-confirms
 * in the first document, the reload unloads that document while a read is in
 * flight, and the cut read ends in a denial. The popup still posts that denial
 * to the result bus before the reload commits and then clears the stash, so
 * the reloaded page finds the request expired and the denial is the only
 * result. Traced in cat21-wallet run 48750029266: the cat coin's `/output`
 * read never left, the denial was `cat-utxo-refused` (unknown content), and it
 * arrived 2 ms before the reload's navigation committed.
 */
export async function openCat21RequestPopup(
  context: BrowserContext,
  extensionId: string,
  route: string,
  requestId: string
): Promise<Page> {
  const popup = await context.newPage();
  await popup.goto(
    `chrome-extension://${extensionId}/index.html#/${route}?cat21RequestId=${requestId}`
  );
  return popup;
}

/**
 * Read the wallet's own regtest address from the Receive UI (ground truth —
 * whatever the keychain actually derives on regtest, no assumptions about
 * coin type). `kind` selects the native-segwit funding address (`btc`) or
 * the taproot ordinals address (`btc-taproot`) where minted cats land.
 */
export async function readReceiveAddress(
  page: Page,
  extensionId: string,
  kind: 'btc' | 'btc-taproot'
): Promise<string> {
  await page.goto(`chrome-extension://${extensionId}/index.html#/receive/${kind}`);
  const displayer = page.getByTestId('address-displayer');
  await displayer.waitFor({ state: 'visible' });
  // AddressDisplayer renders the address as 4-char <span> groups with a CSS
  // column gap (no literal spaces), so textContent is the raw address.
  const text = (await displayer.textContent()) ?? '';
  const address = text.trim();
  if (!address) throw new Error(`empty ${kind} address in Receive UI`);
  return address;
}

/**
 * Every result the popup posted for `requestId`, in arrival order, as the
 * listener `captureCat21Result` installs records them. More than one means
 * the request ran more than once.
 */
export async function readCat21ResultHistory(
  context: BrowserContext,
  requestId: string
): Promise<unknown[]> {
  const [sw] = context.serviceWorkers();
  if (!sw) return [];
  return sw.evaluate((rid: string) => {
    const g = self as unknown as { __cat21ResultHistory?: Record<string, unknown[]> };
    return g.__cat21ResultHistory?.[rid] ?? [];
  }, requestId);
}

/**
 * Capture the Path-3 result envelope the popup posts on
 * `chrome.runtime.sendMessage` (source `cat21-result-bus`) when the autoconfirm
 * finalises. This is how payload-returning actions (create-ask -> an ask,
 * buy -> a bid) surface their outcome to the agent; unlike mint/transfer/accept
 * they do not broadcast, so there is no txid to capture.
 *
 * NO MOCK: this installs a real `chrome.runtime.onMessage` listener in the
 * extension's own MV3 service worker and reads back the real envelope the
 * production `postCat21Result` emits. Call it BEFORE opening the confirm route so
 * the listener is armed when the autoconfirm fires.
 */
export async function captureCat21Result(
  context: BrowserContext,
  requestId: string,
  { timeoutMs = 90_000 }: { timeoutMs?: number } = {}
): Promise<{ ok: boolean; value?: Record<string, unknown> }> {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');

  await sw.evaluate(() => {
    const g = self as unknown as {
      __cat21Results?: Record<string, unknown>;
      __cat21ResultHistory?: Record<string, unknown[]>;
      __cat21ResultListenerInstalled?: boolean;
    };
    g.__cat21Results = g.__cat21Results ?? {};
    g.__cat21ResultHistory = g.__cat21ResultHistory ?? {};
    if (!g.__cat21ResultListenerInstalled) {
      g.__cat21ResultListenerInstalled = true;
      chrome.runtime.onMessage.addListener((msg: unknown) => {
        const m = msg as { source?: string; requestId?: string; result?: unknown };
        if (m && m.source === 'cat21-result-bus' && typeof m.requestId === 'string') {
          const results = g.__cat21Results as Record<string, unknown>;
          const history = g.__cat21ResultHistory as Record<string, unknown[]>;
          results[m.requestId] = m.result;
          // Every result in arrival order (`readCat21ResultHistory`).
          history[m.requestId] = [...(history[m.requestId] ?? []), m.result];
        }
        return undefined;
      });
    }
  });

  const start = Date.now();
  for (;;) {
    const captured = await sw.evaluate((rid: string) => {
      const g = self as unknown as { __cat21Results?: Record<string, unknown> };
      return (g.__cat21Results?.[rid] ?? null) as {
        ok: boolean;
        value?: Record<string, unknown>;
      } | null;
    }, requestId);
    if (captured) return captured;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`cat21 result for ${requestId} never posted within ${timeoutMs}ms`);
    }
    await new Promise(res => setTimeout(res, 1000));
  }
}
