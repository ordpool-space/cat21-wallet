/**
 * The agent's read tools (`wallet_status`, `list_cats`, `fee_rates`,
 * `cat21_ord_status`), answered in the service worker for the NMH port
 * (`attachNativeHostToPopupRelay` routes only NMH probes here). Every answer is
 * read when the call comes, from the stored wallet state, the spend ledger,
 * the same services the popup reads through (the UTXO service with its cat
 * protection, the fee rates) and cat21-ord; nothing is cached.
 *
 * Written for a small model: every `wallet_status` says in `next` what to do
 * next, and a refusal names its fix. Public values only: addresses, balances,
 * cats, limits; key access derives the addresses and nothing private leaves.
 * A locked wallet reports what it can without the keys (network, agent mode,
 * limits) and says to unlock it.
 */
import * as btc from '@scure/btc-signer';
import type { AgentPolicy, CoreFundingUtxo } from 'ordpool-sdk/core';

import { getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';
import { bitcoinNetworkToNetworkMode } from '@leather.io/models';
import type { Cat21OrdApiClient } from '@leather.io/services';

import {
  fetchCatById,
  fetchCatByNumber,
  fetchCatIdsAtAddress,
  fetchCatIdsAtAddressSkippingOthers,
} from '@shared/cat21/cat21-ord-cats';
import { FREED_COINS_TEXT, heldCoinsText } from '@shared/cat21/spent-coin-refusals';
import { worstOf } from '@shared/cat21/spent-outpoints';
import { LIMITS_UNREADABLE_SENTENCE } from '@shared/cat21/stored-agent-policy';

import { toBidNetwork } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';

import type { AccountPublic, ExpectedAccount } from './background-signer';
import { storedAgentAccount } from './decode-agent-policy';
import { decodeWalletProbeState } from './decode-wallet-probe-state';
import type { TouchedCoins } from './spent-coins';

/** `wallet_status`: what the agent needs before it acts. */
interface WalletStatusAnswer {
  connected: true;
  unlocked: boolean;
  /** The Bitcoin network of the active configuration (regtest included), null while unknown. */
  network: string | null;
  agentMode: 'active' | 'off';
  /** Where the agent's sats come from and change returns; null while locked. */
  paymentAddress: string | null;
  /** Where cats land; null while locked. */
  ordinalsAddress: string | null;
  /**
   * The spendable sats of the payment address: no cat, no asset, and none of `heldSats`.
   * Null while locked or not known.
   */
  spendableSats: number | null;
  /**
   * The sats of its other coins without a cat or an asset: those an earlier transaction of
   * this wallet spends or may still spend. Null while `spendableSats` is.
   */
  heldSats: number | null;
  /** The per-action limit and what is left of today's (UTC); null without a policy. */
  limits: { perActionSats: number; remainingTodaySats: number } | null;
  /** What to do next, in one sentence. */
  next: string;
}

/** One cat of `list_cats`. */
interface ListedCat {
  catId: string;
  catNumber: number;
  outpoint: { txid: string; vout: number };
  valueSats: number | null;
}

/** One open ask of `orderbook_asks`: checked fields only, no free text. */
interface OrderbookAsk {
  catId: string;
  catNumber: number;
  priceSats: number;
  sellerPaymentAddress: string;
}

/** One open bid on the account's own cats, for `orderbook_bids`. */
interface OrderbookBid {
  bidId: string;
  catId: string;
  bidSats: number;
  buyerOrdinalsAddress: string;
}

/** A page of a paged answer; `nextPage` null on the last one. */
interface Page<T> {
  items: T[];
  nextPage: number | null;
}

/** `fee_rates`: the wallet's three tiers, sat/vB. */
interface FeeRatesAnswer {
  fastSatPerVb: number;
  normalSatPerVb: number;
  slowSatPerVb: number;
}

interface MakeProbeWiresArgs {
  /** Whether the session key exists; its value is not read. */
  isUnlocked(): Promise<boolean>;
  /** The stored redux root (`persist:root`). */
  readRoot(): Promise<unknown>;
  /** The account's public values, pinned to `expected` (`readPublicAccount`). */
  readAccount(expected: ExpectedAccount): Promise<AccountPublic>;
  /** `SpendLedger.spentToday`. */
  spentToday(accountId: string): Promise<number>;
  /** The `available` bucket of the native-segwit descriptor. */
  availableUtxos(fingerprint: string, nativeSegwitDescriptor: string): Promise<CoreFundingUtxo[]>;
  /** Which of these coins a transaction of this wallet holds, or held once; rejects when unknown. */
  touchedAmong(outpoints: readonly string[]): Promise<TouchedCoins>;
  cat21OrdClient: Pick<Cat21OrdApiClient, 'fetchAddressCat21s' | 'fetchCat21' | 'fetchStatus'>;
  /** The wallet's fee rates (`fetchBitcoinFeeRates`, fresh). */
  feeRates(): Promise<{
    high: { rate: number };
    standard: { rate: number };
    low: { rate: number };
  }>;
  /** The orderbook's public reads (`orderbookReads`), raw JSON. */
  orderbook: {
    asksPage(itemsPerPage: number, page: number): Promise<unknown>;
    bidsOnOutpoint(txid: string, vout: number): Promise<unknown>;
  };
}

/** The `@scure/btc-signer` network an address is decoded on. */
type ScureNetwork = ReturnType<typeof getBtcSignerLibNetworkConfigByMode>;

/** Asks per `orderbook_asks` page (the orderbook serves 1 to 100). */
const ASKS_PER_PAGE = 25;

/** Own cats per `orderbook_bids` page; each costs one cat21-ord and one Orderbook request. */
const CATS_PER_BIDS_PAGE = 10;

/** Requests one tool call has open at once against cat21-ord and the orderbook. */
const MAX_PARALLEL_REQUESTS = 4;

/**
 * Requests open at once across every read tool call of the service worker,
 * whatever number of calls an agent starts in parallel. The per-call limit
 * above keeps one call from taking all of them.
 */
const MAX_OPEN_REQUESTS_TOTAL = 8;

/**
 * A gate that lets at most `limit` calls of `run` be open at once; the rest
 * wait in order. A finished call hands its slot straight to the next waiter,
 * so a caller arriving in between cannot take it as well.
 */
function openRequestGate(limit: number) {
  let open = 0;
  const waiting: (() => void)[] = [];
  function release(): void {
    const next = waiting.shift();
    if (next) next();
    else open -= 1;
  }
  return {
    async run<R>(call: () => Promise<R>): Promise<R> {
      if (open < limit) open += 1;
      else await new Promise<void>(resolve => waiting.push(resolve));
      try {
        return await call();
      } finally {
        release();
      }
    },
  };
}

/**
 * `items.map(fn)` with at most `limit` calls of `fn` running at once; the
 * answers keep the order of `items`. A rejection rejects the whole call and
 * starts no further call: nobody reads the answers of a failed call.
 */
async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  let failed = false;
  async function worker(): Promise<void> {
    while (!failed && next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await fn(items[index]);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Refuses a page that is not a whole number from 1, naming the tool to call. */
function assertPage(page: number, tool: string): void {
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new Error(`page is a whole number from 1: call ${tool} with page 1 first.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Bitcoin's 21 million BTC in sats; no amount is larger. */
const MAX_MONEY_SATS = 2_100_000_000_000_000;

function isSats(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_MONEY_SATS
  );
}

/** A bid id as the orderbook assigns it: a UUID v4. */
const BID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function isCatNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** An address that decodes on `network`; anything else is refused. */
function isAddressOn(value: unknown, network: ScureNetwork): value is string {
  if (typeof value !== 'string' || value.length > 100) return false;
  try {
    btc.Address(network).decode(value);
    return true;
  } catch {
    return false;
  }
}

function nextStep(
  unlocked: boolean,
  stored: { policy: AgentPolicy | null; policyDamaged: boolean } | null
): string {
  if (!stored) {
    return 'The wallet has no active account on a known network: ask the person to open the wallet and pick an account.';
  }
  if (!unlocked) {
    return 'The wallet is locked: ask the person to unlock it, then call wallet_status again.';
  }
  if (stored.policyDamaged) return LIMITS_UNREADABLE_SENTENCE;
  if (!stored.policy?.enabled) {
    return 'Agent mode is off: only the person can turn it on in the wallet. Calls with mode manual ask the person.';
  }
  return 'Ready: call list_cats, fee_rates or orderbook_asks, or act with a cat21_* tool within the limits.';
}

/** The `<txid>:<vout>:<offset>` satpoint of a cat as its outpoint; anything else throws. */
function outpointOf(satpoint: string): { txid: string; vout: number } {
  const match = /^([0-9a-f]{64}):(0|[1-9]\d{0,9}):\d+$/u.exec(satpoint);
  if (!match) throw new Error(`cat21-ord sent a malformed satpoint: ${satpoint}`);
  return { txid: match[1], vout: Number(match[2]) };
}

/** A read the status can do without: its failure reports null, not an error. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

export function makeReadOnlyProbeWires(args: MakeProbeWiresArgs) {
  /** What the coins of a descriptor can pay, and why some of them cannot. */
  async function readSpendable(fingerprint: string, descriptor: string) {
    const coins = await args.availableUtxos(fingerprint, descriptor);
    const { held, freed } = await args.touchedAmong(
      coins.map(({ txid, vout }) => `${txid}:${vout}`)
    );
    let sats = 0;
    let heldSats = 0;
    for (const { txid, vout, value } of coins) {
      const outpoint = `${txid}:${vout}`;
      if (held.has(outpoint) || freed.has(outpoint)) heldSats += value;
      else sats += value;
    }
    const worst = worstOf([...held.values()]);
    const why = [
      ...(worst === null ? [] : [heldCoinsText(worst)]),
      ...(freed.size > 0 ? [FREED_COINS_TEXT] : []),
    ];
    return { sats, heldSats, why };
  }
  // One gate for the wires' lifetime: the service worker builds them once.
  const gate = openRequestGate(MAX_OPEN_REQUESTS_TOTAL);
  const ord = {
    fetchAddressCat21s(...call: Parameters<Cat21OrdApiClient['fetchAddressCat21s']>) {
      return gate.run(() => args.cat21OrdClient.fetchAddressCat21s(...call));
    },
    fetchCat21(...call: Parameters<Cat21OrdApiClient['fetchCat21']>) {
      return gate.run(() => args.cat21OrdClient.fetchCat21(...call));
    },
    fetchStatus() {
      return gate.run(() => args.cat21OrdClient.fetchStatus());
    },
  };
  const orderbook = {
    asksPage(itemsPerPage: number, page: number) {
      return gate.run(() => args.orderbook.asksPage(itemsPerPage, page));
    },
    bidsOnOutpoint(txid: string, vout: number) {
      return gate.run(() => args.orderbook.bidsOnOutpoint(txid, vout));
    },
  };
  // Calls that overlap share one read of the account's public values, so a
  // burst of probes decrypts the seed once; the result lives only until that
  // read settles, nothing is kept between calls.
  const reading = new Map<string, Promise<AccountPublic>>();
  function readAccountOnce(expected: ExpectedAccount): Promise<AccountPublic> {
    const key = `${expected.accountId}/${expected.network}`;
    const inFlight = reading.get(key);
    if (inFlight) return inFlight;
    const read = args.readAccount(expected).finally(() => reading.delete(key));
    reading.set(key, read);
    return read;
  }

  /**
   * The wallet's network as the orderbook's `network` field names it
   * (`toBidNetwork`: every test network is `testnet3` there, as the wallet
   * posts its bids and asks) and its scure form, for checking addresses.
   */
  async function walletNetwork(): Promise<{ network: ScureNetwork; orderbookNetwork: string }> {
    const bitcoinNetwork = decodeWalletProbeState(await args.readRoot()).bitcoinNetwork;
    if (bitcoinNetwork === null) throw new Error('The wallet is on no known network.');
    return {
      network: getBtcSignerLibNetworkConfigByMode(bitcoinNetworkToNetworkMode(bitcoinNetwork)),
      orderbookNetwork: toBidNetwork(bitcoinNetwork),
    };
  }

  /** The unlocked account's public values, or a refusal that names the fix. */
  async function unlockedAccount() {
    if (!(await args.isUnlocked())) {
      throw new Error('The wallet is locked: ask the person to unlock it.');
    }
    const stored = storedAgentAccount(await args.readRoot(), args.readRoot);
    if (!stored) throw new Error('The wallet has no active account on a known network.');
    return { stored, account: await readAccountOnce(stored.expected) };
  }

  return {
    async readWalletStatus(): Promise<WalletStatusAnswer> {
      const unlocked = await args.isUnlocked();
      const root = await args.readRoot();
      const network = decodeWalletProbeState(root).bitcoinNetwork;
      const stored = storedAgentAccount(root, args.readRoot);
      const policy = stored?.policy ?? null;
      const spent =
        policy && stored ? await orNull(() => args.spentToday(stored.expected.accountId)) : null;
      const status: WalletStatusAnswer = {
        connected: true,
        unlocked,
        network,
        agentMode: policy?.enabled ? 'active' : 'off',
        paymentAddress: null,
        ordinalsAddress: null,
        spendableSats: null,
        heldSats: null,
        // Unknown while the ledger cannot be read: null, not a guess.
        limits:
          policy && spent !== null
            ? {
                perActionSats: policy.maxSpendPerActionSats,
                remainingTodaySats: Math.max(0, policy.dailyCapSats - spent),
              }
            : null,
        next: nextStep(unlocked, stored),
      };
      if (!unlocked || !stored) return status;
      const account = await readAccountOnce(stored.expected);
      const [fingerprint] = stored.expected.accountId.split(':');
      // A coin read that fails leaves the balance unknown; the status stands.
      const spendable = await orNull(() =>
        readSpendable(fingerprint, account.nativeSegwitDescriptor)
      );
      return {
        ...status,
        paymentAddress: account.paymentAddress,
        ordinalsAddress: account.ordinalsAddress,
        spendableSats: spendable ? spendable.sats : null,
        heldSats: spendable ? spendable.heldSats : null,
        next: spendable?.why.length
          ? [status.next, ...spendable.why, 'heldSats counts them, spendableSats does not.'].join(
              ' '
            )
          : status.next,
      };
    },

    async listCatsAtActiveAccount(): Promise<ListedCat[]> {
      const { account } = await unlockedAccount();
      const catIds = await fetchCatIdsAtAddress(ord, account.ordinalsAddress);
      return mapLimited(catIds, MAX_PARALLEL_REQUESTS, async catId => {
        const cat = await fetchCatById(ord, catId);
        return {
          catId,
          catNumber: cat.number,
          outpoint: outpointOf(cat.satpoint),
          valueSats: cat.value ?? null,
        };
      });
    },

    async orderbookAsks(page: number): Promise<Page<OrderbookAsk>> {
      assertPage(page, 'orderbook_asks');
      const { network, orderbookNetwork } = await walletNetwork();
      const answer = await orderbook.asksPage(ASKS_PER_PAGE, page);
      if (!isRecord(answer) || !Array.isArray(answer.items) || !isCatNumber(answer.total)) {
        throw new Error('The orderbook sent an answer of another shape: try again later.');
      }
      const checked = answer.items.flatMap(item =>
        isRecord(item) &&
        item.network === orderbookNetwork &&
        isCatNumber(item.catNumber) &&
        isSats(item.askSats) &&
        isAddressOn(item.payTo, network) &&
        typeof item.catTxid === 'string' &&
        typeof item.catVout === 'number'
          ? [
              {
                catNumber: item.catNumber,
                priceSats: item.askSats,
                payTo: item.payTo,
                outpoint: `${item.catTxid}:${item.catVout}`,
              },
            ]
          : []
      );
      // The cat id a buy needs, from cat21-ord by number (`/cat/<number>`),
      // read now. A row whose cat cat21-ord cannot name, or that no longer sits
      // on the listed coin (it moved), is left out like any row that fails.
      const resolved = await mapLimited(checked, MAX_PARALLEL_REQUESTS, async item => {
        const cat = await fetchCatByNumber(ord, item.catNumber, { skipCache: true }).catch(
          () => null
        );
        if (
          !cat ||
          cat.number !== item.catNumber ||
          !cat.satpoint.startsWith(`${item.outpoint}:`)
        ) {
          return [];
        }
        return [
          {
            catId: cat.catId,
            catNumber: item.catNumber,
            priceSats: item.priceSats,
            sellerPaymentAddress: item.payTo,
          },
        ];
      });
      return {
        items: resolved.flat(),
        nextPage: page * ASKS_PER_PAGE < answer.total ? page + 1 : null,
      };
    },

    async orderbookBids(page: number): Promise<Page<OrderbookBid>> {
      assertPage(page, 'orderbook_bids');
      const { account } = await unlockedAccount();
      const { network, orderbookNetwork } = await walletNetwork();
      // Read now, not from a cache: a cat that moved has its bids elsewhere.
      // An entry of cat21-ord's list that is not a cat key is left out, so it
      // hides no other cat's bids.
      const ownCats = await fetchCatIdsAtAddressSkippingOthers(ord, account.ordinalsAddress, {
        skipCache: true,
      });
      const pageCats = ownCats.slice((page - 1) * CATS_PER_BIDS_PAGE, page * CATS_PER_BIDS_PAGE);
      const perCat = await mapLimited(pageCats, MAX_PARALLEL_REQUESTS, async catId => {
        const outpoint = outpointOf((await fetchCatById(ord, catId, { skipCache: true })).satpoint);
        const bids = await orderbook.bidsOnOutpoint(outpoint.txid, outpoint.vout);
        if (!Array.isArray(bids)) {
          throw new Error('The orderbook sent an answer of another shape: try again later.');
        }
        return bids.flatMap(bid =>
          isRecord(bid) &&
          bid.network === orderbookNetwork &&
          typeof bid.id === 'string' &&
          BID_ID.test(bid.id) &&
          isSats(bid.bidSats) &&
          bid.catTxid === outpoint.txid &&
          bid.catVout === outpoint.vout &&
          isAddressOn(bid.buyerOrdinalsAddress, network)
            ? [
                {
                  bidId: bid.id,
                  catId,
                  bidSats: bid.bidSats,
                  buyerOrdinalsAddress: bid.buyerOrdinalsAddress,
                },
              ]
            : []
        );
      });
      return {
        items: perCat.flat(),
        nextPage: page * CATS_PER_BIDS_PAGE < ownCats.length ? page + 1 : null,
      };
    },

    async readFeeRates(): Promise<FeeRatesAnswer> {
      const { high, standard, low } = await args.feeRates();
      return { fastSatPerVb: high.rate, normalSatPerVb: standard.rate, slowSatPerVb: low.rate };
    },

    async readCat21OrdStatus() {
      try {
        const status = await ord.fetchStatus();
        return { reachable: true, height: status.height, cats: status.cats };
      } catch {
        return { reachable: false };
      }
    },
  };
}
