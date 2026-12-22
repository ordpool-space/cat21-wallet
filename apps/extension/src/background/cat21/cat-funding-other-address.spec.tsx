/**
 * Which coins a cat action pays with. Never one at another address of the
 * account than the payment address (receive index 0/0), the case of a seed that
 * was also used in another wallet, and for the agent never one a broadcast of
 * this wallet already spent. For mint, transfer and bid, through the popup's deps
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
import {
  type AgentPolicy,
  type CatUtxoContent,
  type UtxoClassification,
  cat21OrdKeyOfCat,
  formatSats,
  parseCatId,
} from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveAddressAt } from '@leather.io/bitcoin';
import { defaultCurrentNetwork } from '@leather.io/models';
import {
  coinSats,
  getAddressScanService,
  getCat21OrdApiClient,
  getOrdpoolFeeRatesClient,
  getUtxosService,
} from '@leather.io/services';
import { keychainSlice } from '@leather.io/state/keychains';
import { walletSlice } from '@leather.io/state/wallet';

import { tellingSpends } from '@shared/cat21/after-broadcast';
import type { Cat21OrdCat } from '@shared/cat21/cat21-ord-cats';

import { CAT21_ORDERBOOK_BASE_URL } from '@app/common/cat21-orderbook/cat21-orderbook.types';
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

import { createAgentCoins, heldAt } from './agent-coins';
import { runAutonomousCat21Call } from './background-agent-call';
import { type ExpectedAccount, createBackgroundSigner, keyAccessOn } from './background-signer';
import { postBidWithSession } from './cat21-deps-io';
import { type Cat21RpcDeps, Cat21RpcService } from './cat21-rpc.service';
import { namingWhatStaysBooked } from './daily-limit-booking';
import { initBackgroundServices } from './init-background-services';
import { keepScans } from './kept-scans';
import { answerCat21SpendPort } from './manual-spend-booking';
import { createSpendLedger } from './spend-ledger';
import type { Cat21Intent, Cat21RpcResult } from './types';

vi.mock('@stacks/encryption', async importOriginal =>
  (await import('@tests/unit/key-stretching-once')).decryptingOnce(importOriginal)
);
vi.mock('@scure/bip39', async importOriginal =>
  (await import('@tests/unit/key-stretching-once')).seedingOnce(importOriginal)
);

interface Io {
  /** The bids handed to the orderbook post. */
  posted: { psbtBase64: string }[];
  /** How many asks reached the orderbook. */
  asks: number;
  /** Runs while the content of the cat's coin is read. */
  whileReadingCat: (() => Promise<unknown>) | null;
  /** Runs once the agent has signed. */
  whenSigned: (() => Promise<unknown>) | null;
  /** The code the orderbook refuses a post with (HTTP 400), or null when it takes it. */
  postRefusal: string | null;
  /** A post without a clear answer: the status without a code, or none at all. */
  postUnclear: 502 | 'no-answer' | null;
  /** Hands the funding pick every free coin of the scan, as a list without its address filter would. */
  unfiltered: boolean;
  /** The coins the popup told the service worker of, before and after each broadcast. */
  toldSpent: [string, string[]][];
  /** The answer to a broadcast, null for the txid of what was sent. */
  broadcastAnswer: (() => Response | Error | Promise<Response>) | null;
  /** What the content scan finds, by outpoint; a coin not named is clean. */
  content: Map<string, UtxoClassification | 'failed'>;
  /** Every outpoint the content scan was asked for. */
  scanned: string[];
  /** The network's fee rate. */
  feeRate: number;
}
const io = vi.hoisted(
  (): Io => ({
    posted: [],
    asks: 0,
    whileReadingCat: null,
    whenSigned: null,
    postRefusal: null,
    postUnclear: null,
    unfiltered: false,
    toldSpent: [],
    broadcastAnswer: null,
    content: new Map(),
    scanned: [],
    feeRate: 2,
  })
);

/** The orderbook's `POST`s: takes the ask or the bid, or refuses it with `io.postRefusal`. */
function orderbookPost(posted: unknown): Promise<Response> {
  if (io.postUnclear === 'no-answer') return Promise.reject(new TypeError('Failed to fetch'));
  if (io.postUnclear) {
    return Promise.resolve(new Response('<html>bad gateway</html>', { status: io.postUnclear }));
  }
  if (io.postRefusal) {
    const refusal = JSON.stringify({ statusCode: 400, code: io.postRefusal });
    return Promise.resolve(new Response(refusal, { status: 400 }));
  }
  if (typeof posted === 'object' && posted !== null && 'askSats' in posted) io.asks += 1;
  else if (typeof posted === 'object' && posted !== null && 'psbtBase64' in posted) {
    io.posted.push({ psbtBase64: String(posted.psbtBase64) });
  } else return Promise.reject(new Error('neither an ask nor a bid'));
  return Promise.resolve(new Response(null, { status: 201 }));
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

// The popup's scans of coins at other addresses run the port's own function.
vi.mock('@app/features/plain-send-coins/classify-coin', () => ({
  classifyOutpointAt: (outpoint: string) => classify(outpoint),
}));
vi.mock('./cat21-deps-io', async importOriginal => ({
  ...(await importOriginal<typeof import('./cat21-deps-io')>()),
  ordContentPorts: () => ({
    classifyOutpoint: classify,
    catUtxoContent: {
      inspectCatUtxo: async (outpoint: string) => {
        await io.whileReadingCat?.();
        return onlyTheCat(outpoint);
      },
    },
  }),
}));

/** What the content scan answers for an outpoint: `io.content`, else clean. */
function classify(outpoint: string): Promise<UtxoClassification> {
  io.scanned.push(outpoint);
  const content = io.content.get(outpoint) ?? 'clean';
  return content === 'failed'
    ? Promise.reject(new Error('ord: HTTP 503'))
    : Promise.resolve(content);
}

function feeRatesOf(rate: number) {
  return { high: { rate }, standard: { rate }, low: { rate } };
}

function onlyTheCat(outpoint: string): CatUtxoContent {
  return {
    indexed: true,
    assets: [{ kind: 'cat', catId: CAT_ID, number: 7, satpoint: `${outpoint}:0`, sat: 5_000 }],
    runeNames: [],
    runeBalances: null,
  };
}

const NAMED_ASSETS: UtxoClassification = {
  verdict: 'has-assets',
  assets: {
    inscriptionIds: [`${'ab'.repeat(32)}i0`],
    runeNames: [],
    catIds: [],
    cats: [],
    catSat: null,
    rareSat: null,
    runeBalances: null,
    rareSats: [],
    incomplete: false,
  },
};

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

/**
 * Answers Esplora for `coins`, which a broadcast does not change (an electrs
 * that lags), and takes every broadcast with its txid or `io.broadcastAnswer`,
 * and answers for the orderbook (`orderbookPost`).
 */
function fakeEsplora(coins: Coin[]) {
  const broadcast: string[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (init?.method === 'POST' && url.endsWith('/tx') && typeof init.body === 'string') {
      const rawHex = init.body;
      broadcast.push(rawHex);
      const answer = io.broadcastAnswer?.();
      if (answer instanceof Error) return Promise.reject(answer);
      if (answer) return Promise.resolve(answer);
      return Promise.resolve(new Response(btc.Transaction.fromRaw(hex.decode(rawHex)).id));
    }
    if (url.startsWith(`${CAT21_ORDERBOOK_BASE_URL}/api/v1/`) && typeof init?.body === 'string') {
      return orderbookPost(JSON.parse(init.body));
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

/** The spend ledger over a storage in memory; with `losesReadBack` no read answers after a booking. */
function ledgerInMemory({ losesReadBack = false } = {}) {
  const store = new Map<string, unknown>();
  let isBooked = false;
  return createSpendLedger({
    local: {
      get: (key: string) =>
        losesReadBack && isBooked
          ? Promise.reject(new Error('storage is gone'))
          : Promise.resolve(store.has(key) ? { [key]: store.get(key) } : {}),
      set: (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) store.set(key, structuredClone(value));
        isBooked = JSON.stringify(items).includes('"sats"');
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

/** The browser's `chrome.storage.session`; `fails` makes every read reject. */
function sessionArea() {
  const items = new Map<string, unknown>();
  const area = {
    fails: false,
    /** Makes every write reject; reads go on. */
    full: false,
    get: (key: string) =>
      area.fails
        ? Promise.reject(new Error('storage is gone'))
        : Promise.resolve(items.has(key) ? { [key]: structuredClone(items.get(key)) } : {}),
    set: (entries: Record<string, unknown>) => {
      if (area.full) return Promise.reject(new Error('QUOTA_BYTES'));
      for (const [key, value] of Object.entries(entries)) items.set(key, structuredClone(value));
      return Promise.resolve();
    },
  };
  return area;
}

/** One service worker, as background.ts wires it; its storages outlive it. */
function startWorker({ ledger = ledgerInMemory(), area = sessionArea() } = {}) {
  const coins = createAgentCoins({
    scan: ({ fingerprint, descriptor }) =>
      getUtxosService().getDescriptorUtxos(fingerprint, descriptor),
    area,
    now: () => 0,
    readSpend: () => Promise.reject(new Error('no outspend read here')),
  });
  const scanOtherCoin = keepScans((_network: string, outpoint) => classify(outpoint));
  return { ledger, area, coins, scanOtherCoin };
}
type Worker = ReturnType<typeof startWorker>;

/** Runs `io.whenSigned` between the agent's signature and what follows it. */
async function afterSigning<T>(signed: T): Promise<T> {
  await io.whenSigned?.();
  return signed;
}

function runAgent(action: Action, worker: Worker): Promise<Cat21RpcResult> {
  return agentCall(action, ACTIONS[action], catFor(action), worker);
}

async function agentCall(
  action: Action | 'accept_bid',
  intent: Cat21Intent,
  cat: Cat21OrdCat,
  { ledger, coins, scanOtherCoin }: Worker
): Promise<Cat21RpcResult> {
  const root = await stored();
  const keyAccess = keyAccessOn(areas(root));
  return runAutonomousCat21Call(
    { type: `cat21_${action}`, payload: { ...intent, mode: 'autonomous' } },
    {
      isUnlocked: () => keyAccess.isUnlocked(),
      readRoot: () => Promise.resolve(root),
      startCall: () => coins.startCall(),
      signerFor: (expected: ExpectedAccount, readPolicy, checkedPolicy, coinAddresses, call) => {
        const signer = createBackgroundSigner({
          keyAccess,
          ledger,
          expected: () => expected,
          policy: () => readPolicy(),
          checkedPolicy,
          coinAddresses,
          spentAmong: outpoints => call.spentAmong(outpoints),
          now: () => Date.now(),
        });
        return {
          ...signer,
          signSilently: (...args) => signer.signSilently(...args).then(afterSigning),
          signBidInputs: (...args) => signer.signBidInputs(...args).then(afterSigning),
        };
      },
      spentToday: id => ledger.spentToday(id),
      fetchCat: () => Promise.resolve(cat),
      // As `readCatFunding` in background.ts.
      readFunding: (fingerprint, descriptor, paymentAddress) =>
        coins.read({ fingerprint, descriptor }).then(utxos => ({
          ...catFunding(utxos, paymentAddress),
          held: heldAt(utxos, paymentAddress),
        })),
      contentPorts: () => ({
        classifyOutpoint: classify,
        catUtxoContent: { inspectCatUtxo: outpoint => Promise.resolve(onlyTheCat(outpoint)) },
      }),
      scanOtherCoin,
      feeRates: () => Promise.resolve(feeRatesOf(io.feeRate)),
      broadcaster: (_network, call) =>
        tellingSpends(
          broadcastViaBitcoinApi(rawHex =>
            fetch('https://api.ordpool.space/api/tx', { method: 'POST', body: rawHex })
          ),
          {
            hold: attempt => call.hold(attempt),
            settle: async (attempt, outcome) => void (await coins.settle(attempt, outcome)),
          }
        ),
      bidPoster: session => postBidWithSession({ ...session, storage: sessionStorage() }),
      askPublisher: () => () => Promise.resolve(),
    }
  );
}

/** The popup's side: the deps hook on the real store and software signer. */
async function popupDeps(
  action: Action,
  { ledger, coins }: Worker,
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
            noteSpend: (attempt, outcome) => {
              io.toldSpent.push([outcome, attempt.outpoints]);
              return coins.settle(attempt, outcome);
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
                spentAmong: outpoints => coins.startCall().spentAmong(outpoints),
                now: () => Date.now(),
              }),
            spentToday: id => ledger.spentToday(id),
            spentSince: (outpoint, since) => coins.spentSince(outpoint, since),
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
    deps = useCat21RpcDeps(action === 'mint' ? undefined : CAT_ID, undefined);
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
async function runPopup(action: Action, worker: Worker): Promise<Cat21RpcResult> {
  const deps = await popupDeps(action, worker);
  const service = new Cat21RpcService(deps);
  const coin = fundingPreviewCoin(await simulateFundingPreview(ACTIONS[action], deps, null));
  return namingWhatStaysBooked(deps.bookings, () => {
    if (action === 'mint') return service.mint(ACTIONS.mint, 'popup', coin);
    if (action === 'transfer') return service.transfer(ACTIONS.transfer, 'popup', coin);
    return service.placeBid(ACTIONS.place_bid, 'popup', coin);
  });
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
async function run(
  path: keyof typeof PATHS,
  action: Action,
  coins: Coin[],
  worker: Worker = startWorker()
) {
  const broadcast = fakeEsplora(coins);
  const signatures = countAccountSignatures(await account());
  const result = await PATHS[path](action, worker);
  return {
    result,
    sent: broadcast.length,
    posted: io.posted.length,
    signatures: signatures.count,
    booked: await worker.ledger.spentToday(ACCOUNT_ID),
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
 * it runs on across the cases, as the limiter remembers its last starts. It
 * starts a day ahead of the machine's clock, which the limiter reads between two
 * cases: a start in the future would make it wait.
 */
let clock = Date.now() + 24 * 60 * 60 * 1_000;

beforeEach(() => {
  io.posted.length = 0;
  io.asks = 0;
  io.whileReadingCat = null;
  io.whenSigned = null;
  io.postRefusal = null;
  io.postUnclear = null;
  io.unfiltered = false;
  io.toldSpent.length = 0;
  io.broadcastAnswer = null;
  io.content.clear();
  io.scanned.length = 0;
  io.feeRate = 2;
  vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1_000));
  initBackgroundServices(() => defaultCurrentNetwork);
  // Every case starts with a full address scan, as after an unlock.
  getAddressScanService().forgetFrontiers();
  vi.spyOn(getOrdpoolFeeRatesClient(), 'fetchBitcoinFeeRates').mockImplementation(() =>
    Promise.resolve(feeRatesOf(io.feeRate))
  );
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
    const told = [
      ['unclear', spent],
      ['sent', spent],
    ];
    expect(io.toldSpent).toEqual(c.path === 'popup' && sent > 0 ? told : []);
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
          message: `Up to 100\u00a0000\u00a0sats sit at other addresses of this account and cannot pay here. To use them, first send everything to your own address ${BIP84_FIRST_ADDRESS} with "Send max".`,
        },
      },
    });
  });

  describe.each(['popup', 'agent'] as const)('%s: the sats elsewhere are what', path => {
    const OWN = `${RECEIVE_1_COIN.txid}:0`;
    async function satsElsewhere(coins: Coin[]) {
      const { result } = await run(path, 'mint', coins);
      if (result.ok) throw new Error('expected a refusal');
      return result.value.otherAddressFunds?.sats ?? null;
    }

    it.each([
      ['has-assets', NAMED_ASSETS],
      ['a failed scan', 'failed'],
    ] as const)('the send form sends: not a coin with %s', async (_label, content) => {
      io.content.set(OWN, content);
      expect(await satsElsewhere([RECEIVE_1_COIN, await changeCoin()])).toBe(60_000);
      expect(await satsElsewhere([RECEIVE_1_COIN])).toBeNull();
    });

    it('pays its own fee', async () => {
      const small = { ...RECEIVE_1_COIN, value: 1_000 };
      expect(await satsElsewhere([small])).toBe(1_000);
      io.feeRate = 20;
      expect(await satsElsewhere([small])).toBeNull();
    });
  });

  it.each(['popup', 'agent'] as const)(
    '%s: a booking that was written but could not be read back is not known to count',
    async path => {
      const worker = startWorker({ ledger: ledgerInMemory({ losesReadBack: true }) });
      const broadcast = fakeEsplora([PAYMENT_COIN]);
      const result = await PATHS[path]('mint', worker);
      expect(broadcast).toEqual([]);
      if (result.ok) throw new Error('expected a refusal');
      expect(result.value.detail).toContain('booking-unclear');
      expect(result.value.dailyLimit).toEqual({
        bookedSats: null,
        message: "It is not known whether this attempt counts towards today's limit.",
      });
    }
  );

  it('sees the first payment to the payment address after a scan that found only a higher one used', async () => {
    const worker = startWorker();
    const coins = [RECEIVE_1_COIN];
    fakeEsplora(coins);
    expect((await runAgent('mint', worker)).ok).toBe(false);
    coins.push(PAYMENT_COIN);
    // A worker without the 30 s read, the address scan's memory still there.
    const { result, spent } = await run('agent', 'mint', coins, startWorker(worker));
    expect(result).toMatchObject({ ok: true });
    expect(spent).toEqual([`${PAYMENT_COIN.txid}:0`]);
  });

  it.each(['popup', 'agent'] as const)(
    '%s: a coin elsewhere is scanned once, a scan that failed again',
    async path => {
      const [own, failing] = [RECEIVE_1_COIN, await changeCoin()].map(c => `${c.txid}:${c.vout}`);
      const coins = [RECEIVE_1_COIN, await changeCoin()];
      const worker = startWorker();
      io.content.set(failing, 'failed');
      const deps = path === 'popup' ? await popupDeps('mint', worker) : null;
      async function refusedSats() {
        fakeEsplora(coins);
        const result = deps
          ? await new Cat21RpcService(deps).mint(ACTIONS.mint, 'popup')
          : await runAgent('mint', worker);
        return result.ok ? null : result.value.otherAddressFunds?.sats;
      }
      expect(await refusedSats()).toBe(40_000);
      io.content.delete(failing);
      expect(await refusedSats()).toBe(100_000);
      expect(await refusedSats()).toBe(100_000);
      expect(io.scanned.filter(outpoint => outpoint === own)).toHaveLength(1);
      expect(io.scanned.filter(outpoint => outpoint === failing)).toHaveLength(2);
    }
  );

  it('scans coins elsewhere for a refusal only', async () => {
    await run('agent', 'mint', [RECEIVE_1_COIN, PAYMENT_COIN]);
    expect(new Set(io.scanned)).toEqual(new Set([PAYMENT_OUTPOINT]));
  });

  it.each(['popup', 'agent'] as const)(
    '%s: a bid the orderbook refuses for a foreign script reads as not posted',
    async path => {
      io.postRefusal = 'psbt-prevout-script-mismatch';
      const { result, posted, booked } = await run(path, 'place_bid', [PAYMENT_COIN]);
      expect(posted).toBe(0);
      expect(result).toEqual({
        ok: false,
        value: {
          reason: 'broadcast-failed',
          detail: 'bid-post-failed: rejected: psbt-prevout-script-mismatch',
          dailyLimit: { bookedSats: booked, message: expect.any(String) },
        },
      });
      expect(result.ok ? '' : humanizeCat21Error(result.value.reason, result.value.detail)).toBe(
        'Your bid could not be posted to the orderbook. Nothing was sent. Try again in a moment.'
      );
    }
  );

  it.each([
    ['popup', 502],
    ['agent', 502],
    ['popup', 'no-answer'],
    ['agent', 'no-answer'],
  ] as const)(
    '%s: a bid the orderbook may have taken is not called unsent: %s',
    async (path, answer) => {
      io.postUnclear = answer;
      const { result } = await run(path, 'place_bid', [PAYMENT_COIN]);
      if (result.ok) throw new Error('the bid went through');
      const unclear =
        'It is not certain that your bid reached the orderbook. Try again in 10 minutes.';
      expect(result.value.detail).toMatch(/^bid-post-failed: network-error: /u);
      expect(result.value.detail).toContain(unclear);
      expect(humanizeCat21Error(result.value.reason, result.value.detail)).toBe(unclear);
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
  ])('popup: the signer signs a cat coin at $address: $signs', async ({ address, signs }) => {
    // Without a funding read cat21-ord alone says where the cat's coin is.
    fakeEsplora([]);
    const deps = await popupDeps('transfer', startWorker(), ordCat(address));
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

describe('an ask the popup publishes for an agent, the cat already sent by this wallet', () => {
  const CAT_COIN = `${CAT_TXID}:0`;

  async function publishAsk(worker: Worker) {
    fakeEsplora([]);
    vi.spyOn(getCat21OrdApiClient(), 'fetchCat21').mockResolvedValue({
      ...ordCat(BIP86_FIRST_ADDRESS),
      id: cat21OrdKeyOfCat(CAT_ID),
    });
    vi.spyOn(getCat21OrdApiClient(), 'fetchOutput').mockResolvedValue({
      value: 546,
      indexed: true,
      cats: [cat21OrdKeyOfCat(CAT_ID)],
    });
    const service = new Cat21RpcService(await popupDeps('transfer', worker));
    return service.createAsk(
      {
        catId: CAT_ID,
        expectedCatIds: [CAT_ID],
        expectedInscriptionIds: [],
        priceSats: 50_000,
        paymentAddress: BIP84_FIRST_ADDRESS,
      },
      'mcp-nmh'
    );
  }
  const REFUSALS = {
    sent: "coin-already-spent: This cat's coin was spent by another transaction, so your ask was not published.",
    unclear:
      "coin-maybe-spent: This cat's coin may have been spent by another transaction, so your ask was not published. Try again in 10 minutes.",
  };
  function refusal(outcome: keyof typeof REFUSALS) {
    return {
      ok: false,
      value: {
        reason: 'broadcast-failed',
        detail: `ask-publish-failed: ${REFUSALS[outcome]}`,
      },
    };
  }

  it('publishes it while nothing spent the coin', async () => {
    expect(await publishAsk(startWorker())).toMatchObject({ ok: true });
    expect(io.asks).toBe(1);
  });

  it.each(['sent', 'unclear'] as const)(
    '%s before: refused before the coin is read',
    async outcome => {
      const worker = startWorker();
      await worker.coins.settle({ id: 'transfer', outpoints: [CAT_COIN] }, outcome);
      const read = vi.fn(() => Promise.resolve());
      io.whileReadingCat = read;
      expect(await publishAsk(worker)).toEqual(refusal(outcome));
      expect(read).not.toHaveBeenCalled();
      expect(io.asks).toBe(0);
    }
  );

  it('sent while the ask is made: refused right before the POST', async () => {
    const worker = startWorker();
    io.whileReadingCat = () =>
      worker.coins.settle({ id: 'transfer', outpoints: [CAT_COIN] }, 'sent');
    expect(await publishAsk(worker)).toEqual(refusal('sent'));
    expect(io.asks).toBe(0);
  });
});

describe("what a denied attempt keeps of the day's limit", () => {
  const BROADCASTS = [
    ['the node refuses', () => new Response('dust', { status: 400 }), 'broadcast-failed'],
    [
      'the API is busy',
      () => new Response('busy, retry shortly', { status: 503 }),
      'broadcast-failed',
    ],
    [
      'the outcome is unclear',
      () => new Response('bad gateway', { status: 502 }),
      'result-unknown',
    ],
    ['no answer came', () => new Error('timeout'), 'result-unknown'],
  ] as const;

  it.each(
    BROADCASTS.flatMap(([label, answer, reason]) =>
      CASES.filter(c => c.action !== 'place_bid').map(c => ({ ...c, label, answer, reason }))
    )
  )('$path $action, $label: the denial says so', async ({ path, action, answer, reason }) => {
    io.broadcastAnswer = answer;
    const { result, booked } = await run(path, action, [PAYMENT_COIN]);
    expect(booked).toBeGreaterThan(0);
    expect(result).toMatchObject({
      ok: false,
      value: {
        reason,
        dailyLimit: {
          bookedSats: booked,
          message: `This attempt still counts towards today's limit, with ${formatSats(booked)}\u00a0sats.`,
        },
      },
    });
  });

  it.each(['popup', 'agent'] as const)('%s: a bid the orderbook refuses says so', async path => {
    io.postRefusal = 'psbt-prevout-script-mismatch';
    const { result, booked } = await run(path, 'place_bid', [PAYMENT_COIN]);
    expect(booked).toBeGreaterThan(0);
    expect(result).toMatchObject({ value: { dailyLimit: { bookedSats: booked } } });
  });

  it.each(CASES)(
    '$path $action: a refusal by the signer books nothing and says nothing',
    async c => {
      io.unfiltered = true;
      const { result, booked } = await run(c.path, c.action, [RECEIVE_1_COIN, PAYMENT_COIN]);
      expect(booked).toBe(0);
      if (result.ok) throw new Error('the action went through');
      expect(result.value.detail).toMatch(/^sign-failed: /u);
      expect(result.value).not.toHaveProperty('dailyLimit');
    }
  );

  it('names only its own attempt, not an earlier one of the same dialog', async () => {
    // An earlier attempt of the dialog booked 700 sats, another one is unclear.
    const total = { sats: 700, unclear: 1 };
    const result = await namingWhatStaysBooked(
      () => ({ ...total }),
      () => {
        total.sats += 1;
        return Promise.resolve({ ok: false, value: { reason: 'broadcast-failed' } });
      }
    );
    expect(result).toEqual({
      ok: false,
      value: {
        reason: 'broadcast-failed',
        dailyLimit: {
          bookedSats: 1,
          message: "This attempt still counts towards today's limit, with 1\u00a0sat.",
        },
      },
    });
  });
});

const PRICE_SATS = 5_000;

function scriptAt(address: string) {
  return btc.OutScript.encode(btc.Address(btc.NETWORK).decode(address));
}

/**
 * A buyer's half-signed bid on the cat at `address`, laid out as ord's offer:
 * input 0 the cat's coin, unsigned; output 0 the cat at its value, output 1 the
 * price plus that value to the seller's payment address.
 */
function bidOnCatAt(address: string): Uint8Array {
  const buyerKey = new Uint8Array(32).fill(7);
  const buyer = btc.p2wpkh(pubECDSA(buyerKey), btc.NETWORK);
  const tx = new btc.Transaction();
  tx.addInput({
    txid: CAT_TXID,
    index: 0,
    sequence: 0xfffffffd,
    witnessUtxo: { script: scriptAt(address), amount: 546n },
  });
  tx.addInput({
    txid: 'b7'.repeat(32),
    index: 0,
    witnessUtxo: { script: buyer.script, amount: 10_000n },
    sighashType: btc.SigHash.ALL,
  });
  tx.addOutput({ script: buyer.script, amount: 546n });
  tx.addOutputAddress(BIP84_FIRST_ADDRESS, BigInt(PRICE_SATS + 546), btc.NETWORK);
  tx.signIdx(buyerKey, 1);
  return tx.toPSBT();
}

describe('accepting a bid, end to end', () => {
  it.each([
    { path: 'popup', address: BIP86_FIRST_ADDRESS, at: 'taproot', detail: null },
    { path: 'agent', address: BIP86_FIRST_ADDRESS, at: 'taproot', detail: null },
    { path: 'popup', address: BIP84_FIRST_ADDRESS, at: 'payment', detail: null },
    // An agent sells only a cat at the ordinals address, and reads that reason.
    {
      path: 'agent',
      address: BIP84_FIRST_ADDRESS,
      at: 'payment',
      detail: 'sign-failed: cat-input-mismatch',
    },
  ] as const)('$path, the cat at the $at address: $detail', async ({ path, address, detail }) => {
    const worker = startWorker();
    const broadcast = fakeEsplora([]);
    const signatures = countAccountSignatures(await account());
    const cat = ordCat(address);
    const intent = {
      bidPsbt: Buffer.from(bidOnCatAt(address)).toString('base64'),
      expectedCatId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      expectedPriceSats: PRICE_SATS,
      expectedSellerUtxo: { txid: CAT_TXID, vout: 0 },
    };
    const result =
      path === 'agent'
        ? await agentCall('accept_bid', intent, cat, worker)
        : await new Cat21RpcService(await popupDeps('transfer', worker, cat)).acceptBid(
            intent,
            'popup'
          );
    const left = {
      sent: broadcast.length,
      signed: signatures.count > 0,
      booked: await worker.ledger.spentToday(ACCOUNT_ID),
    };
    if (detail) {
      expect(result).toEqual({ ok: false, value: { reason: 'broadcast-failed', detail } });
      expect(left).toEqual({ sent: 0, signed: false, booked: 0 });
      return;
    }
    expect(result).toMatchObject({ ok: true, value: { kind: 'broadcast' } });
    // A sale spends nothing of the day's limit.
    expect(left).toEqual({ sent: 1, signed: true, booked: 0 });
    expect(spentBy(broadcast[0])).toEqual([`${CAT_TXID}:0`, `${'b7'.repeat(32)}:0`]);
  });
});

/** The coins a transaction in raw hex spends. */
function spentBy(rawHex: string): string[] {
  return outpointsOf(btc.Transaction.fromRaw(hex.decode(rawHex)));
}

/** The paying coin of a mint, and a second one large enough for another mint. */
const SECOND_PAYMENT_COIN: Coin = { ...PAYMENT_COIN, txid: 'a3'.repeat(32), value: 90_000 };
const PAYMENT_OUTPOINT = `${PAYMENT_COIN.txid}:0`;
const SECOND_OUTPOINT = `${SECOND_PAYMENT_COIN.txid}:0`;

/** A broadcast of `outpoints` that went out. */
function noteSent(coins: Worker['coins'], ...outpoints: string[]) {
  return coins.settle({ id: crypto.randomUUID(), outpoints }, 'sent');
}

function unclearAnswer() {
  return new Response('bad gateway', { status: 502 });
}

describe('an agent action after a broadcast, while electrs still lists the spent coin', () => {
  it.each([
    { path: 'popup', restart: false, outcome: 'sent' },
    { path: 'popup', restart: true, outcome: 'sent' },
    { path: 'agent', restart: false, outcome: 'sent' },
    { path: 'agent', restart: true, outcome: 'sent' },
    { path: 'popup', restart: true, outcome: 'unclear' },
    { path: 'agent', restart: true, outcome: 'unclear' },
  ] as const)(
    '$path mint $outcome, worker restarted: $restart: the agent pays with another coin or not at all',
    async ({ path, restart, outcome }) => {
      const worker = startWorker();
      if (outcome === 'unclear') io.broadcastAnswer = unclearAnswer;
      const broadcast = fakeEsplora([PAYMENT_COIN, SECOND_PAYMENT_COIN]);
      const first = await PATHS[path]('mint', worker);
      expect(first).toMatchObject(
        outcome === 'sent' ? { ok: true } : { value: { reason: 'result-unknown' } }
      );
      expect(broadcast.map(spentBy)).toEqual([[PAYMENT_OUTPOINT]]);

      io.broadcastAnswer = null;
      const later = restart ? startWorker(worker) : worker;
      expect(await runAgent('mint', later)).toMatchObject({ ok: true });
      expect(broadcast.map(spentBy)).toEqual([[PAYMENT_OUTPOINT], [SECOND_OUTPOINT]]);

      const third = await runAgent('mint', later);
      if (third.ok) throw new Error('expected a refusal');
      expect(third.value.detail).toMatch(/^funding-pick-failed: Insufficient/u);
      // The money is there, and the agent reads so.
      expect(third.value.heldCoins).toEqual({
        sats: PAYMENT_COIN.value + SECOND_PAYMENT_COIN.value,
        message:
          outcome === 'sent'
            ? 'Some coins are held back, because an earlier transaction spent them. Try again once that transaction has confirmed. If it was dropped, the coins are free again within about an hour.'
            : 'Some coins are held back, because an earlier transaction may have spent them. Try again in 10 minutes.',
      });
      expect(broadcast).toHaveLength(2);
    }
  );

  it.each([
    ['a refusal by the node', () => new Response('dust', { status: 400 })],
    ['a busy API', () => new Response('busy, retry shortly', { status: 503 })],
  ])('%s remembers nothing: the coin pays the next try', async (_label, answer) => {
    const worker = startWorker();
    io.broadcastAnswer = answer;
    const broadcast = fakeEsplora([PAYMENT_COIN]);
    expect(await runAgent('mint', worker)).toMatchObject({ value: { reason: 'broadcast-failed' } });
    io.broadcastAnswer = null;
    expect(await runAgent('mint', worker)).toMatchObject({ ok: true });
    expect(broadcast.map(spentBy)).toEqual([[PAYMENT_OUTPOINT], [PAYMENT_OUTPOINT]]);
  });

  it.each([
    { path: 'agent', restart: false },
    { path: 'agent', restart: true },
    { path: 'popup', restart: false },
    { path: 'popup', restart: true },
  ] as const)(
    'the $path POST has no answer yet, worker restarted: $restart: the agent keeps off its coin',
    async ({ path, restart }) => {
      const worker = startWorker();
      io.broadcastAnswer = () => new Promise<Response>(() => undefined);
      const broadcast = fakeEsplora([PAYMENT_COIN, SECOND_PAYMENT_COIN]);
      // Nobody hears of this call again: its worker stops or its page is closed.
      void PATHS[path]('mint', worker);
      await vi.waitFor(() => expect(broadcast).toHaveLength(1), { timeout: 4_000 });

      io.broadcastAnswer = null;
      const later = restart ? startWorker(worker) : worker;
      expect(await runAgent('mint', later)).toMatchObject({ ok: true });
      expect(broadcast.map(spentBy)).toEqual([[PAYMENT_OUTPOINT], [SECOND_OUTPOINT]]);
    }
  );

  it('a clear refusal keeps the note of an earlier broadcast of the same coin', async () => {
    const worker = startWorker();
    const broadcast = fakeEsplora([PAYMENT_COIN]);
    expect(await runPopup('mint', worker)).toMatchObject({ ok: true });
    io.broadcastAnswer = () => new Response('dust', { status: 400 });
    expect(await runPopup('mint', worker)).toMatchObject({ ok: false });
    io.broadcastAnswer = null;
    expect((await runAgent('mint', startWorker(worker))).ok).toBe(false);
    expect(broadcast).toHaveLength(2);
  });

  it('coins that cannot be noted: the agent sends nothing, a person goes on', async () => {
    const worker = startWorker();
    worker.area.full = true;
    const broadcast = fakeEsplora([PAYMENT_COIN]);
    expect(await runAgent('mint', worker)).toMatchObject({
      ok: false,
      value: {
        reason: 'broadcast-failed',
        detail:
          'spent-coins-unreadable: The wallet could not check which coins are already spent, so nothing was sent.',
        dailyLimit: { bookedSats: expect.any(Number) },
      },
    });
    expect(broadcast).toEqual([]);
    expect(await runPopup('mint', worker)).toMatchObject({ ok: true });
    expect(broadcast).toHaveLength(1);
  });

  it('a popup action spends the coin again: only the agent keeps off', async () => {
    const worker = startWorker();
    const broadcast = fakeEsplora([PAYMENT_COIN]);
    expect(await runAgent('mint', worker)).toMatchObject({ ok: true });
    expect(await runPopup('mint', worker)).toMatchObject({ ok: true });
    expect(broadcast.map(spentBy)).toEqual([[PAYMENT_OUTPOINT], [PAYMENT_OUTPOINT]]);
  });

  it('holds back no coin that is gone, at another address or already dust', async () => {
    const { coins } = startWorker();
    const dust = { ...PAYMENT_COIN, txid: 'a4'.repeat(32), value: 300 };
    const listed = [PAYMENT_COIN, RECEIVE_1_COIN, dust];
    fakeEsplora(listed);
    const own = await account();
    const key = { fingerprint: FINGERPRINT, descriptor: own.nativeSegwitDescriptor };
    async function held() {
      return heldAt(await coins.read(key), own.paymentAddress);
    }
    expect(await held()).toBeNull();
    await noteSent(coins, `${RECEIVE_1_COIN.txid}:0`, `${dust.txid}:0`);
    expect(await held()).toBeNull();
    await noteSent(coins, PAYMENT_OUTPOINT);
    expect(await held()).toMatchObject({ sats: 80_000 });
    listed.shift();
    await noteSent(coins, PAYMENT_OUTPOINT);
    expect(await held()).toBeNull();
  });

  it('of the spent coins only the one that would be available is held', async () => {
    const utxo = { ...PAYMENT_COIN, path: '', keyOrigin: '' };
    const [gone, dust, cat] = ['a4', 'a5', 'a6'].map(byte => ({ ...utxo, txid: byte.repeat(32) }));
    const all = [utxo, gone, dust, cat];
    const coins: Worker['coins'] = createAgentCoins({
      scan: async () => {
        // Noted while the read runs, so this read frees none of them.
        await noteSent(coins, ...all.map(({ txid }) => `${txid}:0`));
        return {
          confirmed: all,
          inbound: [],
          outbound: [gone],
          protected: [cat, gone, dust],
          dust: [dust],
          unspendable: [gone, dust, cat],
          available: [utxo],
          unchecked: [],
        };
      },
      area: sessionArea(),
      now: () => 0,
      readSpend: () => Promise.reject(new Error('not asked')),
    });
    const { held } = await coins.read({ fingerprint: FINGERPRINT, descriptor: 'wpkh(any)' });
    expect(held).toEqual([{ utxo, outcome: 'sent' }]);
  });

  it('a held coin with a cat is no money that comes back: it counts nowhere', async () => {
    const { coins } = startWorker();
    fakeEsplora([PAYMENT_COIN]);
    vi.spyOn(getCat21OrdApiClient(), 'fetchOutput').mockResolvedValue({
      value: 80_000,
      indexed: true,
      cats: [`${CAT_ID}i0`],
    });
    const own = await account();
    const key = { fingerprint: FINGERPRINT, descriptor: own.nativeSegwitDescriptor };
    expect((await coins.read(key)).protected).toHaveLength(1);
    await noteSent(coins, PAYMENT_OUTPOINT);
    const read = await coins.read(key);
    expect(heldAt(read, own.paymentAddress)).toBeNull();
    expect(coinSats(read, own.paymentAddress)).toMatchObject({ protectedSats: 0 });
  });

  it('wallet_status counts no spent coin, wherever it sat', async () => {
    const { coins } = startWorker();
    fakeEsplora([PAYMENT_COIN, SECOND_PAYMENT_COIN, RECEIVE_1_COIN]);
    const own = await account();
    const key = { fingerprint: FINGERPRINT, descriptor: own.nativeSegwitDescriptor };
    async function status() {
      return coinSats(await coins.read(key), own.paymentAddress);
    }
    expect(await status()).toMatchObject({ spendableSats: 170_000, otherAddressSats: 40_000 });
    await noteSent(coins, PAYMENT_OUTPOINT, `${RECEIVE_1_COIN.txid}:0`);
    expect(await status()).toMatchObject({ spendableSats: 90_000, otherAddressSats: 0 });
  });

  it('a broadcast that went out ends the reuse of the kept read, a refused one does not', async () => {
    const { coins } = startWorker();
    const listed = [PAYMENT_COIN];
    fakeEsplora(listed);
    const { nativeSegwitDescriptor: descriptor } = await account();
    async function txids() {
      const totals = await coins.read({ fingerprint: FINGERPRINT, descriptor });
      return totals.available.map(u => u.txid);
    }
    expect(await txids()).toEqual([PAYMENT_COIN.txid]);
    listed.push(SECOND_PAYMENT_COIN);
    await coins.settle({ id: 'refused', outpoints: [PAYMENT_OUTPOINT] }, 'refused');
    expect(await txids()).toEqual([PAYMENT_COIN.txid]);
    await noteSent(coins, PAYMENT_OUTPOINT);
    expect(await txids()).toEqual([SECOND_PAYMENT_COIN.txid]);
  });

  it('a read in flight at the broadcast does not hand out the spent coin', async () => {
    const { coins } = startWorker();
    fakeEsplora([PAYMENT_COIN, SECOND_PAYMENT_COIN]);
    const answering = fetch;
    const waiting: (() => void)[] = [];
    const answers = new Promise<void>(resolve => void waiting.push(resolve));
    const asked = vi.fn((...request: Parameters<typeof fetch>) =>
      answers.then(() => answering(...request))
    );
    vi.stubGlobal('fetch', asked);
    const { nativeSegwitDescriptor } = await account();
    const reading = coins.read({ fingerprint: FINGERPRINT, descriptor: nativeSegwitDescriptor });
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await noteSent(coins, PAYMENT_OUTPOINT);
    waiting.forEach(answer => answer());
    expect((await reading).available.map(u => u.txid)).toEqual([SECOND_PAYMENT_COIN.txid]);
  });

  it.each([
    [
      'sent',
      'coin-already-spent: This coin was already used in an earlier transaction of this wallet, so nothing was signed. Try again once that transaction has confirmed. If it was dropped, the coin is free again within about an hour.',
    ],
    [
      'unclear',
      'coin-maybe-spent: This coin was already used in an earlier transaction of this wallet, so nothing was signed. It is not certain that the earlier transaction was sent. Try again in 10 minutes.',
    ],
  ] as const)(
    'a coin spent (%s) after the agent picked it: the signer refuses, nothing booked',
    async (outcome, text) => {
      const worker = startWorker();
      const { read } = worker.coins;
      // The popup's broadcast lands between the agent's coin read and its signature.
      vi.spyOn(worker.coins, 'read').mockImplementation(async key => {
        const totals = await read(key);
        await worker.coins.settle({ id: 'popup', outpoints: [PAYMENT_OUTPOINT] }, outcome);
        return totals;
      });
      const { result, ...left } = await run('agent', 'mint', [PAYMENT_COIN], worker);
      expect(left).toEqual(NOTHING_LEFT);
      expect(result).toEqual({
        ok: false,
        value: { reason: 'broadcast-failed', detail: `sign-failed: ${text}` },
      });
    }
  );

  it('a coin the popup spends after the agent signed: the agent sends nothing', async () => {
    const worker = startWorker();
    const { startCall } = worker.coins;
    vi.spyOn(worker.coins, 'startCall').mockImplementation(() => {
      const call = startCall();
      return {
        ...call,
        hold: async attempt => {
          await noteSent(worker.coins, PAYMENT_OUTPOINT);
          return call.hold(attempt);
        },
      };
    });
    const { result, sent, booked } = await run('agent', 'mint', [PAYMENT_COIN], worker);
    expect(sent).toBe(0);
    expect(result).toEqual({
      ok: false,
      value: {
        reason: 'broadcast-failed',
        detail:
          'coin-already-spent: This coin was already used in an earlier transaction of this wallet, so nothing was sent. Try again once that transaction has confirmed. If it was dropped, the coin is free again within about an hour.',
        dailyLimit: { bookedSats: booked, message: expect.any(String) },
      },
    });
  });

  it.each(CASES.filter(c => c.path === 'agent'))(
    'spent coins that cannot be read: the agent signs no $action and learns why',
    async ({ action }) => {
      const worker = startWorker();
      worker.area.fails = true;
      const { result, ...left } = await run('agent', action, [PAYMENT_COIN], worker);
      expect(left).toEqual(NOTHING_LEFT);
      expect(result.ok ? '' : result.value.detail).toContain(
        'funding-read-failed: spent-coins-unreadable: The wallet could not check which coins are already spent, so nothing was signed.'
      );
    }
  );

  it('spent coins that turn unreadable at the signature: the agent signs nothing and reads why', async () => {
    const worker = startWorker();
    const { read } = worker.coins;
    vi.spyOn(worker.coins, 'read').mockImplementation(async key => {
      const totals = await read(key);
      worker.area.fails = true;
      return totals;
    });
    const { result, ...left } = await run('agent', 'mint', [PAYMENT_COIN], worker);
    expect(left).toEqual(NOTHING_LEFT);
    expect(result).toMatchObject({
      value: {
        detail:
          'sign-failed: spent-coins-unreadable: The wallet could not check which coins are already spent, so nothing was signed.',
      },
    });
  });

  it('an answer the storage does not take, then a restart: the agent keeps off the coin', async () => {
    const worker = startWorker();
    io.broadcastAnswer = () => {
      worker.area.full = true;
      return new Response('bad gateway', { status: 502 });
    };
    const broadcast = fakeEsplora([PAYMENT_COIN]);
    expect(await runAgent('mint', worker)).toMatchObject({ value: { reason: 'result-unknown' } });
    // The worker stops before the storage takes writes again.
    const restarted = startWorker(worker);
    worker.area.full = false;
    io.broadcastAnswer = null;
    expect((await runAgent('mint', restarted)).ok).toBe(false);
    expect(broadcast).toHaveLength(1);
  });

  // A read of the account releases a spent coin; a call that chose it earlier must not send.
  describe.each(['popup', 'agent'] as const)('another %s action spends the coin, then', spender => {
    it.each([
      ['between the coin read and the signature', 'read'],
      ['between the booking and the signature', 'booking'],
      ['between the signature and the POST', 'signature'],
    ] as const)(
      '%s wallet_status reads the account: the agent sends nothing',
      async (_l, moment) => {
        const worker = startWorker();
        const listed = [PAYMENT_COIN];
        const broadcast = fakeEsplora(listed);
        let isDone = false;
        async function spendAndRelease() {
          if (isDone) return;
          isDone = true;
          expect(await PATHS[spender]('mint', worker)).toMatchObject({ ok: true });
          listed.length = 0;
          const { nativeSegwitDescriptor: descriptor } = await account();
          const status = await worker.coins.read({ fingerprint: FINGERPRINT, descriptor });
          expect(status.available).toEqual([]);
        }
        if (moment === 'read') {
          const { read } = worker.coins;
          vi.spyOn(worker.coins, 'read').mockImplementation(async key => {
            const totals = await read(key);
            await spendAndRelease();
            return totals;
          });
        } else if (moment === 'signature') {
          io.whenSigned = spendAndRelease;
        } else {
          const { bookIfAllowed } = worker.ledger;
          vi.spyOn(worker.ledger, 'bookIfAllowed').mockImplementation(async (...booking) => {
            const booked = await bookIfAllowed(...booking);
            await spendAndRelease();
            return booked;
          });
        }
        const result = await runAgent('mint', worker);
        expect(isDone).toBe(true);
        expect(broadcast.map(spentBy)).toEqual([[PAYMENT_OUTPOINT]]);
        expect(result.ok ? '' : result.value.detail).toContain(
          `coin-already-spent: This coin was already used in an earlier transaction of this wallet, so nothing was ${moment === 'signature' ? 'sent' : 'signed'}.`
        );
        // What was booked before the refusal stays booked, and the agent reads so.
        expect(result.ok ? null : result.value.dailyLimit).toEqual(
          moment === 'read'
            ? undefined
            : {
                bookedSats: expect.any(Number),
                message: expect.stringMatching(/^This attempt still counts towards today's limit/u),
              }
        );
      }
    );
  });

  it('a coin spent after the agent signed its bid: the bid is not posted', async () => {
    const worker = startWorker();
    fakeEsplora([PAYMENT_COIN]);
    io.whenSigned = async () => void (await noteSent(worker.coins, PAYMENT_OUTPOINT));
    const result = await runAgent('place_bid', worker);
    expect(io.posted).toEqual([]);
    expect(result).toMatchObject({
      ok: false,
      value: {
        reason: 'broadcast-failed',
        detail: expect.stringMatching(/coin-already-spent: .*, so nothing was sent\./u),
      },
    });
  });

  it('an answer that breaks off is no refusal: the agent keeps off the coin', async () => {
    const worker = startWorker();
    io.broadcastAnswer = () => {
      const answer = new Response('');
      vi.spyOn(answer, 'text').mockRejectedValue(new TypeError('network error'));
      return answer;
    };
    const broadcast = fakeEsplora([PAYMENT_COIN]);
    expect((await runAgent('mint', worker)).ok).toBe(false);
    io.broadcastAnswer = null;
    expect((await runAgent('mint', worker)).ok).toBe(false);
    expect(broadcast).toHaveLength(1);
  });
});
