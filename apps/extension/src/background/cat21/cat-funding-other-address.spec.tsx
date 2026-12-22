/**
 * What a cat action does with coins at another address of the account than
 * the payment address (receive index 0/0), the case of a seed that was also
 * used in another wallet. For mint, transfer and bid, through the popup's deps
 * (`useCat21RpcDeps`, the preview and its pin) and through the agent's call
 * (`runAutonomousCat21Call`).
 *
 * Real: the address scan, the coin buckets, `catFundingCoins`, the SDK
 * builders, both signers, key access and the spend ledger. Faked: the network
 * reads (Esplora, cat21-ord, the content reads), the broadcast and the bid post.
 */
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';

import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { QueryClient } from '@tanstack/react-query';
import {
  BIP84_FIRST_ADDRESS,
  BIP84_SECOND_ADDRESS,
  BIP86_FIRST_ADDRESS,
  FINGERPRINT,
  MNEMONIC,
  areas,
  storedRoot,
} from '@tests/unit/key-access-fixtures';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { type AgentPolicy, type CatUtxoContent, parseCatId } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveAddressAt } from '@leather.io/bitcoin';
import { defaultCurrentNetwork } from '@leather.io/models';
import { getCat21OrdApiClient, getUtxosService } from '@leather.io/services';
import { keychainSlice } from '@leather.io/state/keychains';
import { walletSlice } from '@leather.io/state/wallet';

import type { Cat21OrdCat } from '@shared/cat21/cat21-ord-cats';

import { humanizeCat21Error } from '@app/features/cat21-confirmation/cat21-error-copy';
import { fundingPreviewCoin } from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { broadcastViaBitcoinApi, catFunding } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import { simulateFundingPreview } from '@app/pages/cat21-confirm/simulate-funding-preview';
import { useCat21RpcDeps } from '@app/pages/cat21-confirm/use-cat21-rpc-deps';
import { LeatherQueryProvider } from '@app/query/leather-query-provider';
import { activeSlice } from '@app/store/active/active.slice';
import { agentPolicySlice } from '@app/store/agent-policy/agent-policy.slice';
import { inMemoryKeySlice } from '@app/store/in-memory-key/in-memory-key.slice';
import { networksSlice } from '@app/store/networks/networks.slice';
import { uiSlice } from '@app/store/ui/ui.slice';

import { runAutonomousCat21Call } from './background-agent-call';
import { type ExpectedAccount, createBackgroundSigner, keyAccessOn } from './background-signer';
import { postBidWithSession } from './cat21-deps-io';
import { type Cat21RpcDeps, Cat21RpcService } from './cat21-rpc.service';
import { initBackgroundServices } from './init-background-services';
import { answerCat21SpendPort } from './manual-spend-booking';
import { createSpendLedger } from './spend-ledger';
import type { Cat21RpcResult } from './types';

interface Io {
  /** The bids handed to the orderbook post. */
  posted: { psbtBase64: string }[];
  /** The code the orderbook refuses a post with (HTTP 400), or null when it takes it. */
  postRefusal: string | null;
  /** Hands the funding pick every free coin of the scan, as a list without its address filter would. */
  unfiltered: boolean;
  /** How often the popup's word of a spend dropped the agent's coin read. */
  coinReadDrops: number;
}
const io = vi.hoisted(
  (): Io => ({ posted: [], postRefusal: null, unfiltered: false, coinReadDrops: 0 })
);

/** The orderbook's `POST /api/v1/bids`: takes the bid, or refuses it with `io.postRefusal`. */
function orderbookPost(_url: string, bid: unknown): Promise<unknown> {
  if (io.postRefusal) {
    const config = { headers: new AxiosHeaders() };
    return Promise.reject(
      new AxiosError('Request failed with status code 400', 'ERR_BAD_REQUEST', config, null, {
        status: 400,
        statusText: 'Bad Request',
        headers: {},
        config,
        data: { statusCode: 400, code: io.postRefusal },
      })
    );
  }
  if (typeof bid !== 'object' || bid === null || !('psbtBase64' in bid)) {
    return Promise.reject(new Error('not a bid'));
  }
  io.posted.push({ psbtBase64: String(bid.psbtBase64) });
  return Promise.resolve({ status: 201 });
}

// The one address comparison of the coin list, real unless a case takes it away.
vi.mock('@leather.io/services', async importOriginal => {
  const actual = await importOriginal<typeof import('@leather.io/services')>();
  return {
    ...actual,
    paysSameScript: (address: string, other: string) =>
      io.unfiltered || actual.paysSameScript(address, other),
  };
});

const ACCOUNT_ID = `${FINGERPRINT}:0`;
const CAT_TXID = 'bb'.repeat(32);
const CAT_ID = parseCatId(CAT_TXID);

vi.mock('./cat21-deps-io', async importOriginal => ({
  ...(await importOriginal<typeof import('./cat21-deps-io')>()),
  ordContentPorts: () => ({
    classifyOutpoint: () => Promise.resolve('clean'),
    catUtxoContent: { inspectCatUtxo: (outpoint: string) => Promise.resolve(onlyTheCat(outpoint)) },
  }),
}));

function onlyTheCat(outpoint: string): CatUtxoContent {
  return {
    indexed: true,
    assets: [{ kind: 'cat', catId: CAT_ID, number: 7, satpoint: `${outpoint}:0`, sat: 5_000 }],
    runeNames: [],
    runeBalances: null,
  };
}

const POLICY: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 1_000,
  allowedCounterparties: [],
};

function ordCat(address: string): Cat21OrdCat {
  return {
    catId: CAT_ID,
    number: 7,
    satpoint: `${CAT_TXID}:0:0`,
    address,
    content_type: null,
    height: 1,
    fee: 1,
    weight: 1,
    value: 546,
    block_hash: null,
    timestamp: 0,
  };
}

interface Coin {
  txid: string;
  vout: number;
  value: number;
  address: string;
}

async function account() {
  const keyAccess = keyAccessOn(areas(await storedRoot()));
  return keyAccess.readAccountPublic({ accountId: ACCOUNT_ID, network: 'mainnet' });
}

/** The account's first change address, m/84'/0'/0'/1/0. */
async function changeAddress() {
  const { nativeSegwitDescriptor } = await account();
  return deriveAddressAt({
    accountDescriptor: nativeSegwitDescriptor,
    network: 'mainnet',
    changeIndex: 1,
    addressIndex: 0,
  }).address;
}

/** Answers Esplora for `coins` and takes every broadcast with its txid. */
function fakeEsplora(coins: Coin[]) {
  const broadcast: string[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (init?.method === 'POST' && url.endsWith('/tx') && typeof init.body === 'string') {
      const rawHex = init.body;
      broadcast.push(rawHex);
      return Promise.resolve(new Response(btc.Transaction.fromRaw(hex.decode(rawHex)).id));
    }
    const match = /\/address\/([^/]+)\/(txs|utxo)/u.exec(url);
    if (!match) return Promise.reject(new Error(`unexpected request: ${url}`));
    const here = coins.filter(coin => coin.address === match[1]);
    const status = { confirmed: true, block_height: 840_000 };
    const body =
      match[2] === 'txs'
        ? here.map(coin => ({ txid: coin.txid, status, vin: [], vout: [] }))
        : here.map(({ txid, vout, value }) => ({ txid, vout, value, status }));
    return Promise.resolve(new Response(JSON.stringify(body)));
  });
  return broadcast;
}

function ledgerInMemory() {
  const store = new Map<string, unknown>();
  return createSpendLedger({
    local: {
      get: (key: string) => Promise.resolve(store.has(key) ? { [key]: store.get(key) } : {}),
      set: (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) store.set(key, structuredClone(value));
        return Promise.resolve();
      },
    },
    now: () => new Date('2026-12-22T12:00:00Z'),
  });
}

const ACTIONS = {
  mint: { recipient: BIP86_FIRST_ADDRESS, feeRate: 2 },
  transfer: { catId: CAT_ID, recipient: BIP84_SECOND_ADDRESS, feeRate: 2 },
  place_bid: {
    catId: CAT_ID,
    expectedCatIds: [CAT_ID],
    expectedInscriptionIds: [],
    catNumber: 7,
    bidSats: 20_000,
    sellerPaymentAddress: BIP84_SECOND_ADDRESS,
    feeRate: 2,
  },
};
type Action = keyof typeof ACTIONS;

function catFor(action: Action) {
  return ordCat(action === 'place_bid' ? BIP84_SECOND_ADDRESS : BIP86_FIRST_ADDRESS);
}

async function stored() {
  return {
    ...(await storedRoot()),
    agentPolicy: { policies: { [ACCOUNT_ID]: POLICY }, spentToday: {} },
  };
}

/** The service worker's session storage, in memory. */
function sessionStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

type Ledger = ReturnType<typeof ledgerInMemory>;

async function runAgent(action: Action, ledger: Ledger): Promise<Cat21RpcResult> {
  const root = await stored();
  const keyAccess = keyAccessOn(areas(root));
  return runAutonomousCat21Call(
    { type: `cat21_${action}`, payload: { ...ACTIONS[action], mode: 'autonomous' } },
    {
      isUnlocked: () => keyAccess.isUnlocked(),
      readRoot: () => Promise.resolve(root),
      signerFor: (expected: ExpectedAccount, readPolicy, checkedPolicy, coinAddresses) =>
        createBackgroundSigner({
          keyAccess,
          ledger,
          expected: () => expected,
          policy: () => readPolicy(),
          checkedPolicy,
          coinAddresses,
          now: () => Date.now(),
        }),
      spentToday: id => ledger.spentToday(id),
      fetchCat: () => Promise.resolve(catFor(action)),
      // As `readCatFunding` in background.ts.
      readFunding: async (fingerprint, descriptor, paymentAddress) =>
        catFunding(
          await getUtxosService().getDescriptorUtxos(fingerprint, descriptor),
          paymentAddress
        ),
      contentPorts: () => ({
        classifyOutpoint: () => Promise.resolve('clean'),
        catUtxoContent: { inspectCatUtxo: outpoint => Promise.resolve(onlyTheCat(outpoint)) },
      }),
      broadcaster: () =>
        broadcastViaBitcoinApi(rawHex =>
          fetch('https://api.ordpool.space/api/tx', { method: 'POST', body: rawHex })
        ),
      bidPoster: signBip322 => postBidWithSession({ signBip322, storage: sessionStorage() }),
      askPublisher: () => () => Promise.resolve(),
    }
  );
}

/** The popup's side: the deps hook on the real store and software signer. */
async function popupDeps(
  action: Action,
  ledger: Ledger,
  cat: Cat21OrdCat = catFor(action)
): Promise<Cat21RpcDeps> {
  const root = await stored();
  const keyAccess = keyAccessOn(areas(root));
  const wallet = {
    fingerprint: FINGERPRINT,
    type: 'software' as const,
    name: 'Wallet 1',
    createdOn: new Date(0).toISOString(),
  };
  const reducer = combineReducers({
    active: activeSlice.reducer,
    agentPolicy: agentPolicySlice.reducer,
    inMemoryKeys: inMemoryKeySlice.reducer,
    keychains: keychainSlice.reducer,
    networks: networksSlice.reducer,
    ui: uiSlice.reducer,
    wallets: walletSlice.reducer,
  });
  const initial = reducer(undefined, { type: 'init' });
  const store = configureStore({
    reducer,
    preloadedState: {
      ...initial,
      wallets: { ...initial.wallets, ids: [FINGERPRINT], entities: { [FINGERPRINT]: wallet } },
    },
  });
  store.dispatch(inMemoryKeySlice.actions.generateWalletKey(MNEMONIC));

  vi.stubGlobal('chrome', {
    ...chrome,
    runtime: {
      ...chrome.runtime,
      // The service worker's spend port, answered by the real booking.
      connect: () => {
        const toWorker: ((message: unknown) => void)[] = [];
        const toPage: ((message: unknown) => void)[] = [];
        answerCat21SpendPort(
          {
            postMessage: message => toPage.forEach(listener => listener(message)),
            onMessage: { addListener: listener => toWorker.push(listener) },
          },
          {
            isOwnPage: () => true,
            dropCoinReads: () => {
              io.coinReadDrops += 1;
            },
            readRoot: () => Promise.resolve(root),
            signerFor: (expected, readPolicy, checkedPolicy, coinAddresses) =>
              createBackgroundSigner({
                keyAccess,
                ledger,
                expected: () => expected,
                policy: () => readPolicy(),
                checkedPolicy,
                coinAddresses,
                now: () => Date.now(),
              }),
            spentToday: id => ledger.spentToday(id),
          }
        );
        return {
          postMessage: (message: unknown) => toWorker.forEach(listener => listener(message)),
          disconnect: () => undefined,
          onMessage: { addListener: (l: (message: unknown) => void) => toPage.push(l) },
          onDisconnect: { addListener: () => undefined },
        };
      },
    },
  });

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['cat21-spent-today', ACCOUNT_ID], 0);
  client.setQueryData(['cat21-ord-cat', CAT_ID], cat);
  let deps: Cat21RpcDeps | undefined;
  function Probe() {
    deps = useCat21RpcDeps(action === 'mint' ? undefined : CAT_ID);
    return null;
  }
  function Providers({ children }: { children: ReactNode }) {
    return (
      <Provider store={store}>
        <MemoryRouter>
          <LeatherQueryProvider
            client={client}
            network={defaultCurrentNetwork}
            environment={{ env: 'testing', github: { org: '', repo: '' } }}
          >
            {children}
          </LeatherQueryProvider>
        </MemoryRouter>
      </Provider>
    );
  }
  renderToString(
    <Providers>
      <Probe />
    </Providers>
  );
  if (!deps) throw new Error('the deps hook did not run');
  return deps;
}

/** The confirm route's click: the preview, then the service with the coin it showed pinned. */
async function runPopup(action: Action, ledger: Ledger): Promise<Cat21RpcResult> {
  const deps = await popupDeps(action, ledger);
  const service = new Cat21RpcService(deps);
  const coin = fundingPreviewCoin(await simulateFundingPreview(ACTIONS[action], deps, null));
  if (action === 'mint') return service.mint(ACTIONS.mint, 'popup', coin);
  if (action === 'transfer') return service.transfer(ACTIONS.transfer, 'popup', coin);
  return service.placeBid(ACTIONS.place_bid, 'popup', coin);
}

const PATHS = { popup: runPopup, agent: runAgent };

const PAYMENT_COIN: Coin = {
  txid: 'a0'.repeat(32),
  vout: 0,
  value: 80_000,
  address: BIP84_FIRST_ADDRESS,
};
/** Smaller than the payment coin, so the SDK's best fit prefers it. */
const RECEIVE_1_COIN: Coin = {
  txid: 'a1'.repeat(32),
  vout: 0,
  value: 40_000,
  address: BIP84_SECOND_ADDRESS,
};
async function changeCoin(): Promise<Coin> {
  return { txid: 'a2'.repeat(32), vout: 1, value: 60_000, address: await changeAddress() };
}

/**
 * Counts signatures tried with the account's own keys. The SDK's simulation
 * signs with a dummy key. Read at the call: key access wipes its keys after.
 */
function countAccountSignatures(keys: { paymentPublicKey: string; ordinalsPublicKey: string }) {
  const own = [keys.paymentPublicKey, keys.ordinalsPublicKey];
  const signatures = { count: 0 };
  const signIdx = btc.Transaction.prototype.signIdx;
  vi.spyOn(btc.Transaction.prototype, 'signIdx').mockImplementation(function (
    this: btc.Transaction,
    ...args
  ) {
    const [key] = args;
    if (key instanceof Uint8Array && own.includes(hex.encode(pubECDSA(key)))) signatures.count += 1;
    return signIdx.apply(this, args);
  });
  return signatures;
}

/** Runs one action over `coins`: its answer, what left the wallet and what the day's limit lost. */
async function run(path: keyof typeof PATHS, action: Action, coins: Coin[]) {
  const ledger = ledgerInMemory();
  const broadcast = fakeEsplora(coins);
  const signatures = countAccountSignatures(await account());
  const result = await PATHS[path](action, ledger);
  return {
    result,
    sent: broadcast.length,
    posted: io.posted.length,
    signatures: signatures.count,
    booked: await ledger.spentToday(ACCOUNT_ID),
    /** The coins the transaction or bid that left spends. */
    spent: outpointsOf(whatLeft(broadcast)),
  };
}

/** The broadcast transaction, or the posted bid, or null. */
function whatLeft(broadcast: string[]): btc.Transaction | null {
  if (broadcast[0]) return btc.Transaction.fromRaw(hex.decode(broadcast[0]));
  if (io.posted[0]) {
    return btc.Transaction.fromPSBT(Buffer.from(io.posted[0].psbtBase64, 'base64'));
  }
  return null;
}

function outpointsOf(tx: btc.Transaction | null): string[] {
  if (!tx) return [];
  return Array.from({ length: tx.inputsLength }, (_, i) => {
    const { txid, index } = tx.getInput(i);
    return `${hex.encode(txid ?? new Uint8Array())}:${index}`;
  });
}

const NOTHING_LEFT = { sent: 0, posted: 0, signatures: 0, booked: 0, spent: [] };

const CASES = (['popup', 'agent'] as const).flatMap(path =>
  (['mint', 'transfer', 'place_bid'] as const).map(action => ({ path, action }))
);

/**
 * The address limiter lets 50 requests through per 10 s, and a full scan asks
 * more than 40. A clock that moves on with every look keeps it from waiting;
 * it runs on across the cases, as the limiter remembers its last starts.
 */
let clock = Date.parse('2026-12-22T12:00:00Z');

beforeEach(() => {
  io.posted.length = 0;
  io.postRefusal = null;
  io.unfiltered = false;
  io.coinReadDrops = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1_000));
  initBackgroundServices(() => defaultCurrentNetwork);
  vi.spyOn(axios, 'post').mockImplementation(orderbookPost);
  vi.spyOn(getCat21OrdApiClient(), 'fetchOutput').mockImplementation(() =>
    Promise.resolve({ value: 1, indexed: true, cats: [] })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a cat action with coins at other addresses of the account', () => {
  it.each(CASES)('$path $action: only such coins, nothing signed or sent', async c => {
    const { result, ...left } = await run(c.path, c.action, [RECEIVE_1_COIN, await changeCoin()]);
    expect(left).toEqual(NOTHING_LEFT);
    expect(result).toMatchObject({
      ok: false,
      value: { reason: 'intent-invariant-violated' },
    });
    expect(result.ok ? '' : result.value.detail).toMatch(/^funding-pick-failed: Insufficient/u);
  });

  it.each(CASES)('$path $action: the change coin alone, nothing signed or sent', async c => {
    const { result, ...left } = await run(c.path, c.action, [await changeCoin()]);
    expect(left).toEqual(NOTHING_LEFT);
    expect(result.ok).toBe(false);
  });

  it.each(CASES)('$path $action: pays with the payment coin, not the smaller one', async c => {
    const { result, spent, sent, posted, signatures } = await run(c.path, c.action, [
      RECEIVE_1_COIN,
      PAYMENT_COIN,
    ]);
    expect(result.ok).toBe(true);
    expect(sent + posted).toBe(1);
    // A popup's broadcast reaches the service worker; a bid broadcasts nothing.
    expect(io.coinReadDrops).toBe(c.path === 'popup' ? sent : 0);
    // The counter the refused cases read as 0.
    expect(signatures).toBeGreaterThan(0);
    const payment = `${PAYMENT_COIN.txid}:0`;
    expect(spent).toEqual(c.action === 'mint' ? [payment] : [`${CAT_TXID}:0`, payment]);
  });

  it.each(CASES)('$path $action: the refusal tells an agent the sats elsewhere', async c => {
    const { result } = await run(c.path, c.action, [RECEIVE_1_COIN, await changeCoin()]);
    expect(result).toMatchObject({
      ok: false,
      value: {
        otherAddressFunds: {
          sats: 100_000,
          paymentAddress: BIP84_FIRST_ADDRESS,
          message: `100\u00a0000\u00a0sats sit at other addresses of this account and cannot pay here. To use them, send them to ${BIP84_FIRST_ADDRESS} first.`,
        },
      },
    });
  });

  it.each(['popup', 'agent'] as const)(
    '%s: a bid the orderbook refuses for a foreign script reads as not posted',
    async path => {
      io.postRefusal = 'psbt-prevout-script-mismatch';
      const { result, posted } = await run(path, 'place_bid', [PAYMENT_COIN]);
      expect(posted).toBe(0);
      expect(result).toEqual({
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: 'bid-post-failed: rejected: psbt-prevout-script-mismatch',
        },
      });
      expect(result.ok ? '' : humanizeCat21Error(result.value.reason, result.value.detail)).toBe(
        'Your bid could not be posted to the orderbook. Nothing was sent. Try again in a moment.'
      );
    }
  );

  it.each(CASES)('$path $action: a foreign coin past the list, the signer refuses', async c => {
    io.unfiltered = true;
    const { result, ...left } = await run(c.path, c.action, [RECEIVE_1_COIN, PAYMENT_COIN]);
    expect(left).toEqual(NOTHING_LEFT);
    if (result.ok) throw new Error('the action went through');
    expect(result.value.reason).toBe('broadcast-failed');
    expect(result.value.detail).toBe(
      'sign-failed: coin-not-at-payment-address: This coin does not belong to your payment address, so nothing was signed.'
    );
    expect(humanizeCat21Error(result.value.reason, result.value.detail)).toBe(
      'This coin does not belong to your payment address, so nothing was signed.'
    );
  });

  it.each([
    { address: BIP84_FIRST_ADDRESS, signs: true },
    { address: BIP84_SECOND_ADDRESS, signs: false },
  ])("popup: an accept signs the seller's cat at $address: $signs", async ({ address, signs }) => {
    // An accept reads no funding coins; cat21-ord says where the cat's coin is.
    fakeEsplora([]);
    const deps = await popupDeps('transfer', ledgerInMemory(), ordCat(address));
    const bid = new btc.Transaction();
    bid.addInput({
      txid: CAT_TXID,
      index: 0,
      witnessUtxo: {
        script: btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BIP84_FIRST_ADDRESS)),
        amount: 546n,
      },
    });
    bid.addOutputAddress(BIP84_FIRST_ADDRESS, 500n, btc.NETWORK);
    const signed = deps.signWithConfirmation(bid.toPSBT(), ACTIONS.transfer, [0]);
    if (signs) expect((await signed).weight).toBeGreaterThan(0);
    else await expect(signed).rejects.toThrow('spend-refused: coin-not-at-payment-address');
  });
});
