// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { isBefore } from '@tests/unit/document-order';
import BigNumber from 'bignumber.js';
import {
  type AgentPolicy,
  type AssetConsentRequest,
  type CatUtxoContent,
  Network,
  type UtxoAssetDetail,
  type UtxoClassification,
  cat21OrdKeyOfCat,
  formatSatAmount,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import {
  type Mock,
  type MockInstance,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';

import { CAT21_SPEND_PORT, isCat21SpendRequest } from '@shared/cat21-spend-messages';
import { RouteUrls } from '@shared/route-urls';

import { contentIndexEndpoints } from '@app/features/plain-send-coins/content-index-endpoints';
import { readContentWithinLimit } from '@app/features/plain-send-coins/content-read-signal';
import { coinContentScan } from '@app/features/plain-send-coins/use-plain-send-coins';
import { createBackgroundSigner } from '@background/cat21/background-signer';
import { Cat21RpcService } from '@background/cat21/cat21-rpc.service';
import { createSpendLedger } from '@background/cat21/spend-ledger';

import { Cat21ConfirmDialogRoute } from './cat21-confirm-route';

/**
 * The real confirm route on a Path-3 request (an agent's AUTONOMOUS mint
 * over the native host): the autoconfirm waits for today's booked spend from
 * the service worker's spend ledger before it confirms, because the caps
 * check counts from that figure. Mocked at the IO boundaries only: the
 * ledger's port (`chrome.runtime.connect`, the service worker's side), the
 * stashed request (`chrome.storage.session`), the answer to the agent
 * (`chrome.runtime.sendMessage`), and the wallet's store and keychain hooks
 * the deps read (account, keys,
 * network, the signer, which every case asserts is never reached). The
 * service, the SDK gate, the caps and the route run for real.
 */

const ACCOUNT = { fingerprint: 'f00dbabe', accountIndex: 0 };
const ACCOUNT_KEY = 'f00dbabe:0';
/** The compressed public key with the even y of the private key `byte` repeated. */
function publicKeyOf(byte: number) {
  return Uint8Array.from([2, ...btc.utils.pubSchnorr(new Uint8Array(32).fill(byte))]);
}
// The account's public keys and their addresses.
const PAYMENT_KEY = publicKeyOf(2);
const ORDINALS_KEY = publicKeyOf(3);
const PAYMENT = 'bc1qa0qwuze2h85zw7nqpsj3ga0z9geyrgwpp9ee7r';
const ORDINALS = 'bc1p6wsds2al4cnjx209fcangy80exryd6hsddakha72mnhwqkapg3lq7cf60k';
const RECIPIENT = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';
const REQUEST_ID = 'spend-ledger-wait';
const CAT_ID = parseCatId('01'.repeat(32));
/** The sats the cat's coin holds. */
const CAT_SATS = 3_000;

/** The cat's coin with the cat alone on it. */
function catAlone(outpoint: string): CatUtxoContent {
  return {
    indexed: true,
    assets: [{ kind: 'cat', catId: CAT_ID, number: 7, satpoint: `${outpoint}:0`, sat: 5_000 }],
    runeNames: [],
    runeBalances: null,
  };
}

interface LedgerPort {
  /** The port name the page connected with. */
  name: string;
  /** What the page asked the ledger. */
  request: unknown;
  /** Answers the page as the service worker would. */
  reply(message: unknown): void;
  /** Closes the port from the service worker's side, without an answer. */
  close(): void;
}

interface RouteMocks {
  /** The content scan of one coin. */
  scan: Mock<(outpoint: string) => Promise<UtxoClassification>>;
  ledger: LedgerPort | null;
  /** Everything the page asked the ledger, in order. */
  asked: unknown[];
  /** Whether the ledger answers every question at once, booking what it is asked to. */
  answersLedger: boolean;
  /** How many ports the page opened to the service worker. */
  connects: number;
  sign: ReturnType<typeof vi.fn>;
  sendMessage: ReturnType<typeof vi.fn>;
  policy: Record<string, unknown>;
  /** Who hears of a change of the page's own store. */
  storeListeners: Set<() => void>;
  /** The wallet state in the browser's storage, which every window writes. */
  storedRoot: unknown;
  /** Who hears of a change of the browser's storage. */
  storageListeners: Set<(changes: object, area: string) => void>;
  /** The page's fresh read of the coin set; the funding gate holds until it settles. */
  fundingRead(): Promise<void>;
  /** The funding preview's own read of the coin set; the price waits for it. */
  previewRead(): Promise<void>;
  /** Called at each read of the coins from the network. */
  readCoins: Mock<() => void>;
  /** Whether the page's own coin query failed on its last read. */
  coinReadFails: boolean;
  /** The free coins of the account's scan. */
  coins: OwnedUtxo[];
  /** The coins not in a block yet. */
  inbound: OwnedUtxo[];
  /** The coins held back because a cat sits on them. */
  catCoins: OwnedUtxo[];
  /** The coins held back because the cat check gave no answer. */
  uncheckedCoins: OwnedUtxo[];
  /** What the network's bitcoin API answers a broadcast. */
  broadcast: Mock<(rawHex: string) => Promise<Response>>;
  /** What sits on the cat's coin. */
  catContent: Mock<(outpoint: string) => Promise<CatUtxoContent>>;
  /** The address the cat sits at. */
  catAddress: string;
  /** The mode of the stashed request. */
  mode: 'autonomous' | 'manual';
  /** The stashed request's fields beside its mode. */
  intent: Record<string, unknown>;
}

const mocks = vi.hoisted(
  (): RouteMocks => ({
    ledger: null,
    connects: 0,
    asked: [],
    answersLedger: false,
    sign: vi.fn(),
    sendMessage: vi.fn(() => Promise.resolve()),
    policy: {},
    storeListeners: new Set(),
    storedRoot: undefined,
    storageListeners: new Set(),
    fundingRead: () => Promise.resolve(),
    previewRead: () => Promise.resolve(),
    readCoins: vi.fn(),
    coinReadFails: false,
    coins: [],
    inbound: [],
    catCoins: [],
    uncheckedCoins: [],
    broadcast: vi.fn(),
    catContent: vi.fn(),
    catAddress: '',
    mode: 'autonomous',
    intent: {},
    scan: vi.fn(),
  })
);

/** The account's coins as the UTXO service sorts them. */
function coinSet() {
  return {
    available: mocks.coins,
    protected: [...mocks.catCoins, ...mocks.uncheckedCoins],
    unchecked: mocks.uncheckedCoins.map(utxo => ({ utxo, cause: 'cat21-ord did not answer' })),
    outbound: [],
    inbound: mocks.inbound,
    dust: [],
  };
}

// Each hook hands out one object for the page's life, so the deps are built
// once and nothing but the data makes the route compute again.
vi.mock('react-redux', async importOriginal => {
  const store = {
    getState: () => ({ agentPolicy: { policies: mocks.policy } }),
    subscribe: (listener: () => void) => {
      mocks.storeListeners.add(listener);
      return () => mocks.storeListeners.delete(listener);
    },
  };
  return { ...(await importOriginal<object>()), useStore: () => store };
});
vi.mock('@app/store/accounts/account', () => ({ useCurrentAccountId: () => ACCOUNT }));
vi.mock('@app/store/accounts/blockchain/bitcoin/bitcoin.hooks', () => {
  function addKeys(psbt: unknown) {
    return psbt;
  }
  function signingConfig() {
    return undefined;
  }
  return {
    useSignBitcoinTx: () => mocks.sign,
    useAddTapInternalKeysIfMissing: () => addKeys,
    useGetAssumedZeroIndexSigningConfig: () => signingConfig,
  };
});
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitIndexZeroPayerNullable: () => ({
    publicKey: PAYMENT_KEY,
  }),
  useNativeSegwitAccountIndexAddressIndexZero: () => PAYMENT,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootPayer: () => () => ({
    payment: { address: ORDINALS },
    publicKey: ORDINALS_KEY,
  }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'mainnet' } } }),
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/store/in-memory-key/in-memory-key.selectors', () => ({
  useHasActiveInMemoryWalletSecretKey: () => true,
}));
vi.mock('@app/query/bitcoin/clients/bitcoin-client', () => {
  const client = { transactionsApi: { broadcastTransaction: mocks.broadcast } };
  return { useBitcoinClient: () => client };
});
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentNativeSegwitUtxos: () => ({
    isLoading: false,
    isError: mocks.coinReadFails,
    utxos: coinSet(),
    refetchUtxos: () => mocks.fundingRead(),
    // A good read replaces what the query holds, its error included.
    readFreshUtxos: () => {
      mocks.readCoins();
      return mocks.previewRead().then(() => {
        mocks.coinReadFails = false;
        return coinSet();
      });
    },
  }),
}));
vi.mock('@app/common/cat21-orderbook/use-cat21-session-signer', () => ({
  useCat21SessionSigner: () => ({ ordinalsAddress: ORDINALS, signBip322: vi.fn() }),
}));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => undefined,
}));
vi.mock('@app/features/cat21-confirmation/cat21-funding-notice', async importOriginal => ({
  ...(await importOriginal<object>()),
  useRuneEtchingTxids: () => ({}),
}));
vi.mock('@app/features/plain-send-coins/classify-coin', () => ({
  classifyOutpointAt: (outpoint: string) => mocks.scan(outpoint),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));
// What sits on the cat's coin comes from `mocks.catContent`. The coin scan is `classifyOutpointAt` above.
vi.mock('@background/cat21/cat21-deps-io', async importOriginal => {
  const original = await importOriginal<typeof import('@background/cat21/cat21-deps-io')>();
  return {
    ...original,
    ordContentPorts: (network: Parameters<typeof original.ordContentPorts>[0]) => ({
      ...original.ordContentPorts(network),
      catUtxoContent: {
        inspectCatUtxo: (outpoint: string) => mocks.catContent(outpoint),
      },
    }),
  };
});
// The services' container is not built in this page; the cat is cat21-ord's answer.
vi.mock('@leather.io/services', async importOriginal => ({
  ...(await importOriginal<object>()),
  getCat21OrdApiClient: () => ({
    fetchCat21: () =>
      Promise.resolve({
        id: cat21OrdKeyOfCat(CAT_ID),
        number: 7,
        satpoint: `${CAT_ID}:0:0`,
        address: mocks.catAddress,
        content_type: null,
        height: 1,
        fee: 1,
        weight: 1,
        value: CAT_SATS,
        block_hash: null,
        timestamp: 0,
      }),
  }),
  getOrdpoolFeeRatesClient: () => ({
    fetchBitcoinFeeRates: () => Promise.resolve({ standard: { rate: 1 } }),
  }),
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));
// The package does not load in jsdom and no case signs; the coin list reads the
// network's address prefixes from it, mainnet's here.
// The send form's fee math is replaced too: no coin is too small, no fee.
vi.mock('@leather.io/bitcoin', () => ({
  filterUneconomicalUtxos: ({ utxos }: { utxos: OwnedUtxo[] }) => utxos,
  getSpendableAmount: ({ utxos }: { utxos: OwnedUtxo[] }) => ({
    spendableAmount: new BigNumber(utxos.reduce((sum, coin) => sum + coin.value, 0)),
    fee: 0,
  }),
  getBtcSignerLibNetworkConfigByMode: () => ({
    bech32: 'bc',
    pubKeyHash: 0x00,
    scriptHash: 0x05,
    wif: 0x80,
  }),
}));

beforeEach(() => {
  mocks.storedRoot = undefined;
  mocks.storageListeners.clear();
  mocks.ledger = null;
  mocks.connects = 0;
  mocks.asked = [];
  mocks.answersLedger = false;
  mocks.fundingRead = () => Promise.resolve();
  mocks.previewRead = () => Promise.resolve();
  mocks.readCoins.mockReset();
  mocks.coinReadFails = false;
  mocks.coins = [];
  mocks.inbound = [];
  mocks.catCoins = [];
  mocks.uncheckedCoins = [];
  mocks.broadcast.mockReset();
  mocks.catContent.mockReset().mockImplementation(outpoint => Promise.resolve(catAlone(outpoint)));
  mocks.catAddress = ORDINALS;
  mocks.mode = 'autonomous';
  mocks.intent = { recipient: RECIPIENT, feeRate: 5 };
  mocks.scan.mockReset().mockResolvedValue('clean');
  mocks.sign.mockReset();
  mocks.sendMessage.mockClear();
  vi.stubGlobal('chrome', {
    storage: {
      local: { get: () => Promise.resolve({ 'persist:root': mocks.storedRoot }) },
      onChanged: {
        addListener: (listener: () => void) => mocks.storageListeners.add(listener),
        removeListener: (listener: () => void) => mocks.storageListeners.delete(listener),
      },
      session: {
        get: (keys: string[] | string) => {
          const all: Record<string, unknown> = {
            encryptionKey: 'session-key',
            [`cat21-request-${REQUEST_ID}`]: {
              intent: { ...mocks.intent, mode: mocks.mode },
              transport: 'mcp-nmh',
              stashedAt: Date.now(),
            },
          };
          const wanted = Array.isArray(keys) ? keys : [keys];
          return Promise.resolve(
            Object.fromEntries(wanted.filter(key => key in all).map(key => [key, all[key]]))
          );
        },
        set: () => Promise.resolve(),
        remove: () => Promise.resolve(),
      },
    },
    runtime: {
      sendMessage: mocks.sendMessage,
      // The service worker's side of the ledger's port: it keeps the page's
      // question and answers when the test says so.
      connect: ({ name }: { name: string }) => {
        mocks.connects += 1;
        const listeners: ((message: unknown) => void)[] = [];
        const closeListeners: (() => void)[] = [];
        return {
          postMessage(message: unknown) {
            mocks.asked.push(message);
            mocks.ledger = {
              name,
              request: message,
              reply: answer => listeners.forEach(listener => listener(answer)),
              close: () => closeListeners.forEach(listener => listener()),
            };
            if (mocks.answersLedger) mocks.ledger.reply({ ok: true, sats: 2_000 });
          },
          disconnect: () => undefined,
          onMessage: {
            addListener: (listener: (message: unknown) => void) => listeners.push(listener),
          },
          onDisconnect: {
            addListener: (listener: () => void) => closeListeners.push(listener),
          },
        };
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function policy(over: Record<string, unknown> = {}) {
  mocks.policy = {
    [ACCOUNT_KEY]: {
      enabled: true,
      maxSpendPerActionSats: 100_000,
      dailyCapSats: 1_000,
      maxFeeRateSatPerVbyte: 50,
      floorPriceSatsPerCat: 1_000,
      allowedCounterparties: [RECIPIENT],
      ...over,
    },
  };
}

function renderRoute(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  route: string = RouteUrls.Cat21MintConfirm
) {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`${route}?cat21RequestId=${REQUEST_ID}`]}>
        <Routes>
          <Route path={route} element={<Cat21ConfirmDialogRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return client;
}

/** What the route answered the agent: the result it posted on the result bus. */
function answers() {
  return mocks.sendMessage.mock.calls.map(([message]) => message);
}

/** Answers the ledger's pending question inside `act`, so the route re-renders on it. */
async function answerLedger(answer: unknown) {
  await act(async () => {
    mocks.ledger?.reply(answer);
    await Promise.resolve();
  });
}

/** Closes the ledger's port without an answer, inside `act`. */
async function closeLedgerPort() {
  await act(async () => {
    mocks.ledger?.close();
    await Promise.resolve();
  });
}

/** The page asked the ledger, once, for this account's booked spend today. */
async function ledgerAsked() {
  await waitFor(() => expect(mocks.ledger).not.toBeNull());
  expect(mocks.connects).toBe(1);
  expect(mocks.ledger?.name).toBe(CAT21_SPEND_PORT);
  expect(mocks.ledger?.request).toEqual({
    source: 'cat21-spend',
    kind: 'spent-today',
    accountId: ACCOUNT_KEY,
  });
}

/**
 * The dialog is up (the stashed request is read and declared), then all
 * pending work has run. The other gates of the autoconfirm are open by the
 * mocks above (the wallet is unlocked, the funding read is not loading), so
 * what has not been answered by now waits on the ledger alone.
 */
async function everythingButTheLedgerIn() {
  await waitFor(() =>
    expect(document.querySelector('[data-testid="cat21-confirmation-approve"]')).not.toBeNull()
  );
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

describe('the Path-3 autoconfirm and today’s booked spend', () => {
  it('waits while the ledger has not answered: nothing confirmed, nothing signed', async () => {
    policy();
    renderRoute();
    await ledgerAsked();
    // The request and every other read are in; only the ledger is pending.
    await everythingButTheLedgerIn();
    expect(answers()).toEqual([]);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('answers a failed read with the ledger’s reason, and signs nothing', async () => {
    policy();
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: false, reason: 'spend-ledger-failed' });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      requestId: REQUEST_ID,
      result: {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: 'spend-ledger-not-read: spend-ledger-refused: spend-ledger-failed',
        },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('answers with the caps’ refusal once the booked spend is in and leaves too little', async () => {
    // 900 of a 1 000-sat daily cap are booked; the mint's 546-sat postage
    // does not fit, so the caps refuse it, not a missing figure.
    policy();
    renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 900 });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: {
        ok: false,
        value: { reason: 'policy-denied', detail: 'spend-above-daily-cap: 900 + 546 > 1000' },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('a stored figure from before the dialog does not end the wait', async () => {
    // A figure already in the cache (restored, or from an earlier dialog)
    // reads 0 booked; the dialog's own read is pending and will say 900.
    policy();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['cat21-spent-today', ACCOUNT_KEY], 0);
    renderRoute(client);
    await ledgerAsked();
    await everythingButTheLedgerIn();
    expect(answers()).toEqual([]);
    await answerLedger({ ok: true, sats: 900 });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: {
        ok: false,
        value: { reason: 'policy-denied', detail: 'spend-above-daily-cap: 900 + 546 > 1000' },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('answers a port closed without an answer as a ledger not read, and signs nothing', async () => {
    // The service worker went away (restarted, or the port broke) before it
    // answered; the page reads that as a refusal (`no-answer`), never as 0.
    policy();
    renderRoute();
    await ledgerAsked();
    await closeLedgerPort();
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      requestId: REQUEST_ID,
      result: {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: 'spend-ledger-not-read: spend-ledger-refused: no-answer',
        },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('waits while a read of the ledger after the first one is in flight', async () => {
    // The fresh coin read holds the autoconfirm; meanwhile the ledger answers
    // 0, then a second read of it starts (the figure is refetched). When the
    // coin read lands, the route waits for that second read and counts from
    // what it says (900), never from the 0 it held before.
    policy();
    let releaseFunding: (() => void) | undefined;
    mocks.fundingRead = () =>
      new Promise<void>(resolve => {
        releaseFunding = resolve;
      });
    const client = renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await act(async () => {
      void client.invalidateQueries({ queryKey: ['cat21-spent-today', ACCOUNT_KEY] });
      await Promise.resolve();
    });
    await waitFor(() => expect(mocks.connects).toBe(2));
    expect(mocks.ledger?.request).toEqual({
      source: 'cat21-spend',
      kind: 'spent-today',
      accountId: ACCOUNT_KEY,
    });
    await act(async () => {
      releaseFunding?.();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(answers()).toEqual([]);
    await answerLedger({ ok: true, sats: 900 });
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]).toMatchObject({
      result: {
        ok: false,
        value: { reason: 'policy-denied', detail: 'spend-above-daily-cap: 900 + 546 > 1000' },
      },
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});

describe('sats at other addresses of the account', () => {
  /** A free coin at `address`; the first is BIP84's second receive address. */
  function coin(txidByte: string, value: number, address: string): OwnedUtxo {
    return { txid: txidByte.repeat(32), vout: 0, value, address, path: '', keyOrigin: '' };
  }
  const ELSEWHERE = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';

  async function openDialog(coins: OwnedUtxo[], client?: QueryClient) {
    policy({ dailyCapSats: 10_000 });
    mocks.mode = 'manual';
    mocks.answersLedger = true;
    mocks.coins = coins;
    renderRoute(client);
    await everythingButTheLedgerIn();
  }

  function lineIn() {
    return waitFor(() => {
      const line = document.querySelector('[data-testid="cat21-other-address-funds"]');
      expect(line).not.toBeNull();
      return line;
    });
  }

  it('the dialog names them, with the full payment address, before the button', async () => {
    await openDialog([coin('a1', 40_000, ELSEWHERE), coin('a2', 60_000, ELSEWHERE)]);
    await lineIn();
    const line = document.querySelector('[data-testid="cat21-other-address-funds"]');
    expect(line?.textContent).toBe(
      `Up to 100\u00a0000\u00a0sats sit at other addresses of this account and cannot pay here. To use them, first send everything to your own address ${PAYMENT} with "Send max".`
    );
    const approve = document.querySelector('[data-testid="cat21-confirmation-approve"]');
    if (!line || !approve) throw new Error('the line or the button is missing');
    expect(isBefore(line, approve)).toBe(true);
  });

  it('copies the payment address from the sentence', async () => {
    let copied: string | undefined;
    // The clipboard is the page's selected text field at `execCommand('copy')`.
    const copy = vi.fn(() => {
      copied = document.querySelector('textarea')?.value;
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: copy });
    await openDialog([coin('a1', 40_000, ELSEWHERE)]);
    await lineIn();
    const button = document.querySelector('[data-testid="cat21-other-address-copy"]');
    const shown = document.querySelector('[data-testid="cat21-other-address"]');
    expect(shown?.textContent).toBe(PAYMENT);
    if (!button) throw new Error('no button');
    fireEvent.click(button);
    expect(copy).toHaveBeenCalledWith('copy');
    expect(copied).toBe(PAYMENT);
  });

  it('says nothing while a coin is scanned, and none of a coin the send form keeps', async () => {
    const answers: ((content: 'clean') => void)[] = [];
    mocks.scan.mockImplementation(outpoint =>
      outpoint.startsWith('a1')
        ? Promise.reject(new Error('ord: HTTP 503'))
        : new Promise(resolve => answers.push(resolve))
    );
    await openDialog([coin('a1', 40_000, ELSEWHERE), coin('a2', 60_000, ELSEWHERE)]);
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(document.querySelector('[data-testid="cat21-other-address-funds"]')).toBeNull();
    answers[0]('clean');
    expect((await lineIn())?.textContent).toMatch(/^Up to 60\u00a0000\u00a0sats sit/u);
  });

  it('scans no coin elsewhere while the payment address covers the action', async () => {
    await openDialog([coin('a1', 40_000, ELSEWHERE), coin('a3', 90_000, PAYMENT)]);
    await waitFor(() => {
      const approve = document.querySelector('[data-testid="cat21-confirmation-approve"]');
      expect(approve?.hasAttribute('disabled')).toBe(false);
    });
    expect(new Set(mocks.scan.mock.calls.flat())).toEqual(new Set([`${'a3'.repeat(32)}:0`]));
    expect(document.querySelector('[data-testid="cat21-other-address-funds"]')).toBeNull();
  });

  it('says nothing of a coin scanned before, by the send form, while the price is covered', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const scan = coinContentScan(contentIndexEndpoints('mainnet'), `${'a1'.repeat(32)}:0`);
    client.setQueryData(scan.queryKey, 'clean');
    await openDialog([coin('a1', 40_000, ELSEWHERE), coin('a3', 90_000, PAYMENT)], client);
    await waitFor(() => {
      const approve = document.querySelector('[data-testid="cat21-confirmation-approve"]');
      expect(approve?.hasAttribute('disabled')).toBe(false);
    });
    expect(document.querySelector('[data-testid="cat21-other-address-funds"]')).toBeNull();
  });

  it('names them when the coin at the payment address may not pay', async () => {
    mocks.scan.mockImplementation(outpoint =>
      outpoint.startsWith('a3')
        ? Promise.reject(new Error('ord: HTTP 503'))
        : Promise.resolve('clean')
    );
    await openDialog([coin('a1', 40_000, ELSEWHERE), coin('a3', 90_000, PAYMENT)]);
    expect((await lineIn())?.textContent).toMatch(/^Up to 40\u00a0000\u00a0sats sit/u);
  });

  it('scans no coin before the price is in', async () => {
    let releasePreview: (() => void) | undefined;
    mocks.previewRead = () =>
      new Promise<void>(resolve => {
        releasePreview = resolve;
      });
    await openDialog([coin('a1', 40_000, ELSEWHERE)]);
    await waitFor(() => expect(releasePreview).toBeDefined());
    expect(mocks.scan).not.toHaveBeenCalled();
    releasePreview?.();
    await lineIn();
    expect(mocks.scan.mock.calls).toEqual([[`${'a1'.repeat(32)}:0`]]);
  });

  it('says nothing when every coin is at the payment address', async () => {
    await openDialog([coin('a1', 40_000, PAYMENT)]);
    expect(document.querySelector('[data-testid="cat21-other-address-funds"]')).toBeNull();
  });
});

const CAT_ACTION = { catId: CAT_ID, feeRate: 5 };
const BID = {
  ...CAT_ACTION,
  expectedCatIds: [CAT_ID],
  expectedInscriptionIds: [],
  catNumber: 7,
  bidSats: 21_000,
  sellerPaymentAddress: RECIPIENT,
};

function coin(value: number): OwnedUtxo {
  return { txid: 'a1'.repeat(32), vout: 0, value, address: PAYMENT, path: '', keyOrigin: '' };
}

function shown(testId: string) {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function approve() {
  const button = shown('cat21-confirmation-approve');
  if (!button) throw new Error('no Approve button');
  return button;
}

/** Opens the dialog for a request a person decides, with the day's spend read. */
async function openAction(sats = 0, route?: string) {
  mocks.mode = 'manual';
  renderRoute(undefined, route);
  await ledgerAsked();
  await answerLedger({ ok: true, sats });
  await everythingButTheLedgerIn();
}

const ACCEPT = {
  bidPsbt: 'aabbcc',
  expectedCatId: CAT_ID,
  expectedCatIds: [CAT_ID],
  expectedInscriptionIds: [],
  expectedPriceSats: 21_000,
  expectedSellerUtxo: { txid: CAT_ID, vout: 0 },
};
/** Another window stores its wallet state, and this one is told. */
async function storedElsewhere(root: unknown) {
  mocks.storedRoot = root;
  await act(async () => {
    mocks.storageListeners.forEach(listener =>
      listener({ 'persist:root': { newValue: root } }, 'local')
    );
    await Promise.resolve();
  });
}

const HIGH_LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 100_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 0,
  allowedCounterparties: [],
};

/** A confirmation asked for because the coin could not be checked. */
const UNREAD: AssetConsentRequest = {
  network: Network.Mainnet,
  action: 'accept-bid',
  role: 'seller-utxo',
  outpoint: `${CAT_ID}:0`,
  reason: 'content-unknown',
  items: [],
  unchecked: { destinations: [], known: [] },
  reinscription: null,
  statements: ['What sits on this coin could not be checked.'],
  token: 'unread',
};

const OVER_ACTION_LIMIT = 'This is over your per-action spending limit. Raise it in settings.';
const OVER_DAILY_LIMIT =
  'This is over your daily spending limit. Raise it in settings, or try tomorrow.';

const FUNDED_ACTIONS = [
  {
    action: 'mint',
    route: RouteUrls.Cat21MintConfirm,
    intent: { recipient: RECIPIENT, feeRate: 5 },
  },
  {
    action: 'transfer',
    route: RouteUrls.Cat21TransferConfirm,
    intent: { ...CAT_ACTION, recipient: RECIPIENT },
  },
  { action: 'bid', route: RouteUrls.Cat21BuyConfirm, intent: BID },
];

describe('Approve is held with its reason, before any click', () => {
  const NO_FUNDS =
    'Not enough spendable Bitcoin to cover this action’s postage and network fee. Add funds to the payment address. This window finds them by itself once they are confirmed, so you can leave it open.';
  beforeEach(() => {
    mocks.policy = {};
  });

  afterEach(() => {
    vi.useRealTimers();
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it.each(FUNDED_ACTIONS)(
    'an empty wallet holds the button of a $action',
    async ({ route, intent }) => {
      mocks.intent = intent;
      await openAction(0, route);
      await waitFor(() => expect(shown('cat21-funding-notice-checking')).toBeNull());
      expect(approve().hasAttribute('disabled')).toBe(true);
    }
  );

  it.each(FUNDED_ACTIONS)(
    'an empty wallet says why beside the button of a $action',
    async ({ route, intent }) => {
      mocks.intent = intent;
      await openAction(0, route);
      await waitFor(() => expect(shown('cat21-funding-notice-reason')?.textContent).toBe(NO_FUNDS));
      const reason = shown('cat21-funding-notice-reason');
      if (!reason) throw new Error('no reason');
      expect(isBefore(reason, approve())).toBe(true);
    }
  );

  it.each(FUNDED_ACTIONS)(
    'a running scan holds the button of a $action and says so',
    async ({ route, intent }) => {
      mocks.intent = intent;
      mocks.coins = [coin(90_000)];
      mocks.scan.mockReturnValue(new Promise(() => undefined));
      await openAction(0, route);
      await waitFor(() => expect(mocks.scan).toHaveBeenCalled());
      expect(shown('cat21-funding-notice-checking')?.textContent).toBe(
        'Checking that this action won’t spend a coin carrying an asset…'
      );
      expect(approve().hasAttribute('disabled')).toBe(true);
    }
  );

  it.each(FUNDED_ACTIONS)(
    'a clean coin within the limits enables the button of a $action',
    async ({ route, intent }) => {
      policy({ dailyCapSats: 100_000 });
      mocks.intent = intent;
      mocks.coins = [coin(90_000)];
      await openAction(0, route);
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      expect(shown('cat21-confirmation-error')).toBeNull();
    }
  );

  it.each(FUNDED_ACTIONS)(
    'a $action over the limit per action says so without a click',
    async ({ route, intent }) => {
      policy({ maxSpendPerActionSats: 200, dailyCapSats: 100_000 });
      mocks.intent = intent;
      mocks.coins = [coin(90_000)];
      await openAction(0, route);
      await waitFor(() =>
        expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_ACTION_LIMIT)
      );
    }
  );

  it.each(FUNDED_ACTIONS)(
    'a $action over the limit per action holds the button',
    async ({ route, intent }) => {
      policy({ maxSpendPerActionSats: 200, dailyCapSats: 100_000 });
      mocks.intent = intent;
      mocks.coins = [coin(90_000)];
      await openAction(0, route);
      await waitFor(() => expect(shown('cat21-cost-line')).not.toBeNull());
      expect(approve().hasAttribute('disabled')).toBe(true);
    }
  );

  // The postage, the cat's coin or the price alone fits; the network fee beside it does not.
  it.each([
    { ...FUNDED_ACTIONS[0], cap: 547 },
    { ...FUNDED_ACTIONS[1], cap: CAT_SATS + 1 },
    { ...FUNDED_ACTIONS[2], cap: 21_000 + CAT_SATS + 1 },
  ])(
    'a $action over the limit only with its network fee is told too',
    async ({ route, intent, cap }) => {
      policy({ maxSpendPerActionSats: cap, dailyCapSats: 100_000 });
      mocks.intent = intent;
      mocks.coins = [coin(90_000)];
      await openAction(0, route);
      await waitFor(() =>
        expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_ACTION_LIMIT)
      );
      expect(approve().hasAttribute('disabled')).toBe(true);
    }
  );

  it('an ask below the price floor is told and held without a click', async () => {
    policy({ allowedCounterparties: [] });
    mocks.intent = {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 999,
      paymentAddress: PAYMENT,
    };
    await openAction(0, RouteUrls.Cat21CreateAskConfirm);
    await waitFor(() =>
      expect(shown('cat21-confirmation-error')?.textContent).toBe(
        'This price is below your floor. Raise the price, then start again.'
      )
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('an address off the allowed list is named in full on hover without a click', async () => {
    policy({ dailyCapSats: 100_000, allowedCounterparties: [PAYMENT] });
    mocks.coins = [coin(90_000)];
    await openAction();
    await waitFor(() =>
      expect(shown('cat21-confirmation-error')?.getAttribute('title')).toBe(RECIPIENT)
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('counts what was spent today towards the daily limit', async () => {
    policy();
    mocks.coins = [coin(90_000)];
    await openAction(900);
    await waitFor(() =>
      expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_DAILY_LIMIT)
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('names a limit only once today’s spend is read, whatever else is in', async () => {
    policy();
    mocks.mode = 'manual';
    renderRoute();
    await ledgerAsked();
    await waitFor(() => expect(shown('cat21-funding-notice-insufficient')).not.toBeNull());
    expect(shown('cat21-confirmation-error')).toBeNull();
    await answerLedger({ ok: true, sats: 900 });
    await waitFor(() =>
      expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_DAILY_LIMIT)
    );
  });

  it('over a limit with an empty wallet, the limit is the one reason shown', async () => {
    policy({ maxSpendPerActionSats: 200 });
    await openAction();
    await waitFor(() => expect(shown('cat21-funding-notice-checking')).toBeNull());
    expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_ACTION_LIMIT);
    expect(shown('cat21-funding-notice-insufficient')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('tells the limit used up meanwhile, not the answer to a click that names no reason to wait', async () => {
    policy({ dailyCapSats: 10_000 });
    mocks.coins = [coin(90_000)];
    mocks.mode = 'manual';
    const client = renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    fireEvent.click(approve());
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }));
    await answerLedger({ ok: false, reason: 'booking-unclear' });
    const answer = 'The daily limit could not be checked, so nothing was signed.';
    await waitFor(() => expect(shown('cat21-confirmation-error')?.textContent).toContain(answer));
    void client.invalidateQueries({ queryKey: ['cat21-spent-today', ACCOUNT_KEY] });
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' }));
    await answerLedger({ ok: true, sats: 10_000 });
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(true));
    expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_DAILY_LIMIT);
  });

  it('a coin that arrives enables the button in the open dialog', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openAction();
    await waitFor(() => expect(shown('cat21-funding-notice-insufficient')).not.toBeNull());
    mocks.coins = [coin(90_000)];
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    expect(shown('cat21-funding-notice-insufficient')).toBeNull();
  });

  it('reads on after a read that failed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openAction();
    await waitFor(() => expect(shown('cat21-funding-notice-insufficient')).not.toBeNull());
    mocks.previewRead = () => Promise.reject(new Error('funding-read-failed: offline'));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(shown('cat21-funding-notice-unavailable')).not.toBeNull());
    expect(approve().hasAttribute('disabled')).toBe(true);
    mocks.previewRead = () => Promise.resolve();
    mocks.coins = [coin(90_000)];
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
  });

  it('reads on when the first read failed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.coins = [coin(90_000)];
    mocks.previewRead = () => Promise.reject(new Error('funding-read-failed: offline'));
    await openAction();
    await waitFor(() => expect(shown('cat21-funding-notice-unavailable')).not.toBeNull());
    mocks.previewRead = () => Promise.resolve();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
  });

  it('reads on after the page’s own coin query failed beside a good preview', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.answersLedger = true;
    mocks.mode = 'manual';
    mocks.coins = [coin(90_000)];
    const client = renderRoute();
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    mocks.coinReadFails = true;
    await act(() => client.invalidateQueries({ queryKey: ['cat21-spent-today', ACCOUNT_KEY] }));
    await waitFor(() => expect(shown('cat21-funding-notice-unavailable')).not.toBeNull());
    expect(approve().hasAttribute('disabled')).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await act(() => client.invalidateQueries({ queryKey: ['cat21-spent-today', ACCOUNT_KEY] }));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
  });

  it('a coin the index has not read yet enables the button once it has', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.coins = [coin(90_000)];
    mocks.scan.mockRejectedValue(new Error('ord: not indexed'));
    await openAction();
    await waitFor(() => expect(shown('cat21-funding-notice-checking')).toBeNull());
    expect(approve().hasAttribute('disabled')).toBe(true);
    mocks.scan.mockResolvedValue('clean');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
  });

  it('reads no coins again while the button is enabled', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.coins = [coin(90_000)];
    await openAction();
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    const scans = mocks.scan.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(mocks.scan).toHaveBeenCalledTimes(scans);
  });
});

describe('the cat’s coin is read again only while its content is unknown', () => {
  const TRANSFER = { ...CAT_ACTION, recipient: RECIPIENT };

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.policy = {};
    mocks.coins = [coin(90_000)];
  });

  afterEach(() => {
    vi.useRealTimers();
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  function box() {
    return document.querySelector<HTMLInputElement>('[data-testid^="cat21-asset-consent"] input');
  }

  it('a bid held because the coin could not be checked is free once it is', async () => {
    mocks.intent = BID;
    mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
    await openAction(0, RouteUrls.Cat21BuyConfirm);
    await waitFor(() => expect(shown('cat21-cat-unit-refused')).not.toBeNull());
    expect(approve().hasAttribute('disabled')).toBe(true);
    mocks.catContent.mockImplementation(outpoint => Promise.resolve(catAlone(outpoint)));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    expect(shown('cat21-cat-unit-refused')).toBeNull();
  });

  it('a coin the wallet refuses for what is on it is not read again', async () => {
    mocks.intent = BID;
    mocks.catContent.mockImplementation(outpoint =>
      Promise.resolve({ ...catAlone(outpoint), runeNames: ['UNCOMMON•GOODS'] })
    );
    await openAction(0, RouteUrls.Cat21BuyConfirm);
    await waitFor(() => expect(shown('cat21-cat-unit-refused')).not.toBeNull());
    const reads = mocks.catContent.mock.calls.length;
    const coinReads = mocks.readCoins.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(mocks.catContent).toHaveBeenCalledTimes(reads);
    expect(mocks.readCoins).toHaveBeenCalledTimes(coinReads);
  });

  it('a read of the coin that breaks is made again', async () => {
    mocks.intent = BID;
    // An answer without its list of assets, which no rule can read.
    mocks.catContent.mockImplementation(() => Promise.resolve(JSON.parse('{"indexed":true}')));
    await openAction(0, RouteUrls.Cat21BuyConfirm);
    expect(approve().hasAttribute('disabled')).toBe(true);
    mocks.catContent.mockImplementation(outpoint => Promise.resolve(catAlone(outpoint)));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
  });

  it('a tick from before the coin was checked stays gone when a later read fails again', async () => {
    mocks.intent = TRANSFER;
    mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
    await openAction(0, RouteUrls.Cat21TransferConfirm);
    await waitFor(() => expect(box()).not.toBeNull());
    const tick = box();
    if (!tick) throw new Error('no box');
    fireEvent.click(tick);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));

    // One read answers, the next ones fail like before: the same request is back.
    mocks.catContent.mockImplementationOnce(outpoint => Promise.resolve(catAlone(outpoint)));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(box()?.checked).toBe(false));
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('a tick given while the coin could not be checked does not count once it is', async () => {
    mocks.intent = TRANSFER;
    mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
    await openAction(0, RouteUrls.Cat21TransferConfirm);
    await waitFor(() => expect(box()).not.toBeNull());
    const tick = box();
    if (!tick) throw new Error('no box');
    fireEvent.click(tick);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));

    // The coin answers; the next preview, which reads it too, has not yet.
    mocks.catContent.mockImplementation(outpoint => Promise.resolve(catAlone(outpoint)));
    mocks.previewRead = () => new Promise(() => undefined);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(box()).toBeNull());
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  describe('while the button is free, the plan stays as it is shown', () => {
    /** Opens a transfer whose cat coin could not be checked, and ticks its box. */
    async function openTicked() {
      mocks.intent = TRANSFER;
      mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
      await openAction(0, RouteUrls.Cat21TransferConfirm);
      await waitFor(() => expect(box()).not.toBeNull());
      const tick = box();
      if (!tick) throw new Error('no box');
      fireEvent.click(tick);
    }

    /** The sats the button names. */
    function onTheButton() {
      return Number(approve().textContent?.replace(/\D/gu, ''));
    }

    /** A smaller coin the plan would take instead, and that would cost more. */
    function cheaperCoinArrives() {
      const small = { ...coin(onTheButton() + 100), txid: 'b2'.repeat(32) };
      mocks.coins = [coin(90_000), small];
    }

    /** What the coins behind a booking put in, less what comes back to the wallet. */
    function paidBy(request: unknown) {
      if (!isCat21SpendRequest(request) || request.kind !== 'book-manual') {
        throw new Error('the page asked for no booking');
      }
      const tx = btc.Transaction.fromPSBT(hex.decode(request.psbtHex));
      let sats = 0n;
      for (let index = 0; index < tx.inputsLength; index += 1) {
        sats += tx.getInput(index).witnessUtxo?.amount ?? 0n;
      }
      for (let index = 0; index < tx.outputsLength; index += 1) {
        sats -= tx.getOutput(index).amount ?? 0n;
      }
      return Number(sats);
    }

    it('the coins change, and the click pays what stood there', async () => {
      await openTicked();
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      const label = approve().textContent;
      const line = shown('cat21-cost-line')?.textContent;
      const sats = onTheButton();
      const coinReads = mocks.readCoins.mock.calls.length;
      const catReads = mocks.catContent.mock.calls.length;
      cheaperCoinArrives();
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(mocks.readCoins).toHaveBeenCalledTimes(coinReads);
      // The cat's own coin is read on: its content may become known.
      expect(mocks.catContent.mock.calls.length).toBeGreaterThan(catReads);
      expect(approve().hasAttribute('disabled')).toBe(false);
      expect(approve().textContent).toBe(label);
      expect(shown('cat21-cost-line')?.textContent).toBe(line);
      fireEvent.click(approve());
      await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }));
      const request = mocks.ledger?.request;
      await answerLedger({ ok: false, reason: 'read-failed' });
      expect(paidBy(request)).toBe(sats);
    });

    it('a coin set read elsewhere in the wallet changes no plan', async () => {
      await openTicked();
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      const label = approve().textContent;
      const coinReads = mocks.readCoins.mock.calls.length;
      cheaperCoinArrives();
      // Any new render of the page sees the wallet's new set.
      await storedElsewhere({
        agentPolicy: { policies: { [ACCOUNT_KEY]: { ...HIGH_LIMITS } } },
      });
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(mocks.readCoins).toHaveBeenCalledTimes(coinReads);
      expect(approve().hasAttribute('disabled')).toBe(false);
      expect(approve().textContent).toBe(label);
    });

    it('a click that finds the shown coin gone reads the plan again, for a new click', async () => {
      await openTicked();
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      const label = approve().textContent;
      const small = { ...coin(onTheButton() + 100), txid: 'b2'.repeat(32) };
      mocks.coins = [small];
      fireEvent.click(approve());
      await waitFor(() => expect(shown('cat21-confirmation-error')).not.toBeNull());
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      expect(approve().textContent).not.toBe(label);
      expect(mocks.asked).not.toContainEqual(expect.objectContaining({ kind: 'book-manual' }));
    });

    it('a click that finds no coin any more shows that the funds are missing', async () => {
      await openAction();
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      mocks.coins = [];
      fireEvent.click(approve());
      await waitFor(() => expect(shown('cat21-funding-notice-insufficient')).not.toBeNull());
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(mocks.asked).not.toContainEqual(expect.objectContaining({ kind: 'book-manual' }));
    });

    it('a network that comes back reads no plan again', async () => {
      await openTicked();
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      const coinReads = mocks.readCoins.mock.calls.length;
      cheaperCoinArrives();
      await act(async () => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(mocks.readCoins).toHaveBeenCalledTimes(coinReads);
    });

    it('a tick given while the plan is read again waits for that read', async () => {
      mocks.intent = TRANSFER;
      mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
      await openAction(0, RouteUrls.Cat21TransferConfirm);
      await waitFor(() => expect(box()).not.toBeNull());
      let answer: (() => void) | undefined;
      mocks.previewRead = () => new Promise<void>(resolve => (answer = resolve));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      await waitFor(() => expect(answer).toBeDefined());
      const tick = box();
      if (!tick) throw new Error('no box');
      fireEvent.click(tick);
      expect(box()?.checked).toBe(true);
      expect(approve().hasAttribute('disabled')).toBe(true);
      mocks.previewRead = () => Promise.resolve();
      await act(async () => {
        answer?.();
        await vi.advanceTimersByTimeAsync(0);
      });
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    });

    it('an accept with its box ticked does not ask again what to confirm', async () => {
      mocks.intent = ACCEPT;
      const request = vi
        .spyOn(Cat21RpcService.prototype, 'acceptBidConsentRequest')
        .mockResolvedValue(UNREAD);
      try {
        await openAction(0, RouteUrls.Cat21AcceptBidConfirm);
        await waitFor(() => expect(box()).not.toBeNull());
        await act(() => vi.advanceTimersByTimeAsync(30_000));
        const asked = request.mock.calls.length;
        expect(asked).toBeGreaterThan(1);
        const tick = box();
        if (!tick) throw new Error('no box');
        fireEvent.click(tick);
        await act(() => vi.advanceTimersByTimeAsync(90_000));
        expect(request).toHaveBeenCalledTimes(asked);
      } finally {
        request.mockRestore();
      }
    });
  });

  describe('a coin our own time limit ended', () => {
    /** Every read of the cat's coin ends by the limit, as `ordContentPorts` reads it. */
    function limitEndsTheRead() {
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
      mocks.catContent.mockImplementation(outpoint =>
        readContentWithinLimit('cat-coin', outpoint, () => Promise.reject(new Error('aborted')))
      );
    }

    afterEach(async () => {
      vi.restoreAllMocks();
      await readContentWithinLimit('cat-coin', `${CAT_ID}:0`, () => Promise.resolve());
    });

    it.each([
      { action: 'bid', intent: BID, route: RouteUrls.Cat21BuyConfirm },
      { action: 'transfer', intent: TRANSFER, route: RouteUrls.Cat21TransferConfirm },
    ])('a $action does not start to read it over', async ({ intent, route }) => {
      mocks.intent = intent;
      limitEndsTheRead();
      await openAction(0, route);
      await waitFor(() => expect(shown('cat21-cat-unit-refused') ?? box()).not.toBeNull());
      const catReads = mocks.catContent.mock.calls.length;
      const coinReads = mocks.readCoins.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(90_000));
      expect(mocks.catContent).toHaveBeenCalledTimes(catReads);
      expect(mocks.readCoins).toHaveBeenCalledTimes(coinReads);
      expect(approve().hasAttribute('disabled')).toBe(true);
    });

    it('an accept does not ask again what to confirm', async () => {
      mocks.intent = ACCEPT;
      const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
      await readContentWithinLimit('cat-coin', UNREAD.outpoint, () => Promise.resolve());
      timeout.mockRestore();
      const request = vi
        .spyOn(Cat21RpcService.prototype, 'acceptBidConsentRequest')
        .mockResolvedValue(UNREAD);
      await openAction(0, RouteUrls.Cat21AcceptBidConfirm);
      await waitFor(() => expect(box()).not.toBeNull());
      const asked = request.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(90_000));
      expect(request).toHaveBeenCalledTimes(asked);
    });
  });

  it('no moment shows a free button beside a coin that was just checked', async () => {
    mocks.intent = TRANSFER;
    mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
    await openAction(0, RouteUrls.Cat21TransferConfirm);
    await waitFor(() => expect(box()).not.toBeNull());
    const tick = box();
    if (!tick) throw new Error('no box');
    fireEvent.click(tick);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));

    // What the page shows after each paint-ready change, as a click would find it.
    const checkedAndHeld: boolean[] = [];
    const watch = new MutationObserver(() => {
      if (box() == null) checkedAndHeld.push(approve().hasAttribute('disabled'));
    });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true });
    mocks.catContent.mockImplementation(outpoint => Promise.resolve(catAlone(outpoint)));
    mocks.previewRead = () => new Promise(() => undefined);
    // `act` would run every effect before anything else sees the page.
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    try {
      await vi.advanceTimersByTimeAsync(31_000);
      await vi.waitFor(() => expect(checkedAndHeld.length).toBeGreaterThan(0));
    } finally {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      watch.disconnect();
    }
    expect(checkedAndHeld).not.toContain(false);
  });

  it('an accept whose confirmation could not be read asks again until it can', async () => {
    mocks.intent = ACCEPT;
    const request = vi
      .spyOn(Cat21RpcService.prototype, 'acceptBidConsentRequest')
      .mockResolvedValue(UNREAD);
    try {
      await openAction(0, RouteUrls.Cat21AcceptBidConfirm);
      await waitFor(() => expect(box()).not.toBeNull());
      request.mockResolvedValue(null);
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      await waitFor(() => expect(box()).toBeNull());
    } finally {
      request.mockRestore();
    }
  });

  it('a transfer whose coin became known needs no tick', async () => {
    mocks.intent = TRANSFER;
    mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
    await openAction(0, RouteUrls.Cat21TransferConfirm);
    await waitFor(() => expect(box()).not.toBeNull());
    expect(approve().hasAttribute('disabled')).toBe(true);
    mocks.catContent.mockImplementation(outpoint => Promise.resolve(catAlone(outpoint)));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    expect(box()).toBeNull();
  });
});

describe('the limits while today’s spend is not read', () => {
  const NOT_CHECKED =
    'The daily limit could not be checked, so nothing was signed. Try again in a moment.';
  const ASK = {
    catId: CAT_ID,
    expectedCatIds: [CAT_ID],
    expectedInscriptionIds: [],
    priceSats: 999,
    paymentAddress: PAYMENT,
  };

  /** Opens the dialog and leaves the question for today's spend open. */
  async function openUnread(route?: string) {
    mocks.mode = 'manual';
    renderRoute(undefined, route);
    await ledgerAsked();
    await everythingButTheLedgerIn();
  }

  function error() {
    return shown('cat21-confirmation-error')?.textContent ?? null;
  }

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.policy = {};
    mocks.coins = [coin(90_000)];
  });

  afterEach(() => {
    vi.useRealTimers();
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it.each([
    { limit: 'the per-action cap', over: { maxSpendPerActionSats: 200 }, says: 'per-action' },
    { limit: 'the fee rate', over: { maxFeeRateSatPerVbyte: 4 }, says: 'This fee is above' },
    { limit: 'the allowed list', over: { allowedCounterparties: [PAYMENT] }, says: 'allowed list' },
  ])('tells $limit all the same', async ({ over, says }) => {
    policy({ dailyCapSats: 100_000, ...over });
    await openUnread();
    await waitFor(() => expect(error()).toContain(says));
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('tells the price floor of an ask all the same', async () => {
    policy({ allowedCounterparties: [] });
    mocks.intent = ASK;
    await openUnread(RouteUrls.Cat21CreateAskConfirm);
    await waitFor(() => expect(error()).toContain('below your floor'));
  });

  it.each(FUNDED_ACTIONS)(
    'holds the button of a $action and says that it checks',
    async ({ route, intent }) => {
      mocks.intent = intent;
      await openUnread(route);
      await waitFor(() => expect(shown('cat21-cost-line')).not.toBeNull());
      expect(shown('cat21-limits-checking')?.textContent).toBe('Checking your spending limits…');
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(error()).toBeNull();
      await answerLedger({ ok: true, sats: 0 });
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      expect(shown('cat21-limits-checking')).toBeNull();
    }
  );

  it.each(FUNDED_ACTIONS)(
    'a failed read holds the button of a $action with its reason until a later one succeeds',
    async ({ route, intent }) => {
      mocks.intent = intent;
      await openUnread(route);
      await answerLedger({ ok: false, reason: 'read-failed' });
      await waitFor(() => expect(error()).toBe(NOT_CHECKED));
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(shown('cat21-limits-checking')).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      await waitFor(() => expect(mocks.connects).toBeGreaterThan(1));
      await answerLedger({ ok: true, sats: 0 });
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      expect(error()).toBeNull();
    }
  );

  it('a figure whose later read failed no longer counts against the daily limit', async () => {
    policy({ dailyCapSats: 10_000 });
    mocks.mode = 'manual';
    const client = renderRoute();
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 9_500 });
    await waitFor(() => expect(error()).toBe(OVER_DAILY_LIMIT));
    void client.invalidateQueries({ queryKey: ['cat21-spent-today', ACCOUNT_KEY] });
    await waitFor(() => expect(mocks.connects).toBe(2));
    await answerLedger({ ok: false, reason: 'read-failed' });
    await waitFor(() => expect(error()).toBe(NOT_CHECKED));
    expect(approve().hasAttribute('disabled')).toBe(true);
  });

  it('says one thing at a time while the coins are checked as well', async () => {
    mocks.previewRead = () => new Promise(() => undefined);
    await openUnread();
    expect(shown('cat21-funding-notice-checking')).not.toBeNull();
    expect(shown('cat21-limits-checking')).toBeNull();
  });

  it('missing funds stay told beside a failed read', async () => {
    mocks.coins = [];
    await openUnread();
    await answerLedger({ ok: false, reason: 'read-failed' });
    await waitFor(() => expect(error()).toBe(NOT_CHECKED));
    expect(shown('cat21-funding-notice-insufficient')).not.toBeNull();
  });

  it('a read without an answer ends as a failed one', async () => {
    await openUnread();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await waitFor(() => expect(error()).toBe(NOT_CHECKED));
  });

  it('an ask under limits waits for the read, one without limits does not', async () => {
    mocks.intent = ASK;
    await openUnread(RouteUrls.Cat21CreateAskConfirm);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    cleanup();
    mocks.ledger = null;
    mocks.connects = 0;
    policy({ allowedCounterparties: [], floorPriceSatsPerCat: 0 });
    await openUnread(RouteUrls.Cat21CreateAskConfirm);
    await waitFor(() => expect(shown('cat21-limits-checking')).not.toBeNull());
    expect(approve().hasAttribute('disabled')).toBe(true);
  });
});

describe('limits that change while the dialog is open', () => {
  const LIMITS = {
    enabled: true,
    maxSpendPerActionSats: 200,
    dailyCapSats: 100_000,
    maxFeeRateSatPerVbyte: 50,
    floorPriceSatsPerCat: 0,
    allowedCounterparties: [RECIPIENT],
  };

  function rootWith(over: Record<string, unknown>) {
    return { agentPolicy: { policies: { [ACCOUNT_KEY]: { ...LIMITS, ...over } }, spentToday: {} } };
  }

  async function backInTheWindow() {
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  function held() {
    return approve().hasAttribute('disabled');
  }

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.policy = { [ACCOUNT_KEY]: LIMITS };
    mocks.coins = [coin(90_000)];
  });

  afterEach(() => {
    vi.useRealTimers();
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('a limit raised in another window frees the button, and the click uses it', async () => {
    await openAction();
    await waitFor(() =>
      expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_ACTION_LIMIT)
    );
    await storedElsewhere(rootWith({ maxSpendPerActionSats: 100_000 }));
    await waitFor(() => expect(held()).toBe(false));
    expect(shown('cat21-confirmation-error')).toBeNull();
    fireEvent.click(approve());
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }));
  });

  it.each([
    {
      limit: 'the limit per action',
      before: {},
      after: { maxSpendPerActionSats: 100_000 },
      says: OVER_ACTION_LIMIT,
    },
    {
      limit: 'the daily limit',
      before: { maxSpendPerActionSats: 100_000, dailyCapSats: 200 },
      after: { maxSpendPerActionSats: 100_000 },
      says: OVER_DAILY_LIMIT,
    },
    {
      limit: 'the highest fee rate',
      before: { maxSpendPerActionSats: 100_000, maxFeeRateSatPerVbyte: 4 },
      after: { maxSpendPerActionSats: 100_000 },
      says: 'This fee is above your limit. Raise the limit in settings, or start again with a lower fee.',
    },
    {
      limit: 'the allowed list',
      before: { maxSpendPerActionSats: 100_000, allowedCounterparties: [PAYMENT] },
      after: { maxSpendPerActionSats: 100_000 },
      says: 'The address bc1p0xlx…vqzk5jj0 is not on your allowed list. Add it in settings.',
    },
    {
      limit: 'the allowed actions',
      before: { maxSpendPerActionSats: 100_000, allowedOperations: ['cat21_transfer'] },
      after: { maxSpendPerActionSats: 100_000, allowedOperations: ['cat21_mint'] },
      says: 'Your agent settings do not allow this action. Turn it on in settings.',
    },
  ])(
    '$limit changed while the dialog is open frees the button, and nothing is signed by itself',
    async ({ before, after, says }) => {
      mocks.policy = { [ACCOUNT_KEY]: { ...LIMITS, ...before } };
      await openAction();
      await waitFor(() => expect(shown('cat21-confirmation-error')?.textContent).toBe(says));
      expect(held()).toBe(true);
      await storedElsewhere(rootWith(after));
      await waitFor(() => expect(held()).toBe(false));
      expect(shown('cat21-confirmation-error')).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(mocks.asked).toEqual([expect.objectContaining({ kind: 'spent-today' })]);
      expect(mocks.broadcast).not.toHaveBeenCalled();
      expect(answers()).toEqual([]);
    }
  );

  it.each([{ root: 'damaged' }, { root: {} }, { root: { agentPolicy: {} } }])(
    'a stored state that cannot be read ($root) keeps the button held by the last limits',
    async ({ root }) => {
      mocks.policy = { [ACCOUNT_KEY]: { ...LIMITS, maxSpendPerActionSats: 200 } };
      await openAction();
      await waitFor(() =>
        expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_ACTION_LIMIT)
      );
      await storedElsewhere(root);
      expect(held()).toBe(true);
      expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_ACTION_LIMIT);
    }
  );

  describe('the allowed actions changed while the dialog is open', () => {
    const NOT_ALLOWED = 'Your agent settings do not allow this action. Turn it on in settings.';
    const NO_ACTION = { maxSpendPerActionSats: 100_000, allowedOperations: ['cat21_mint'] };
    const EVERY_ACTION = { maxSpendPerActionSats: 100_000 };
    /** Requests that name the cat alone; the gate reads a bid's first bytes only. */
    const NAMED = [
      {
        action: 'an ask',
        route: RouteUrls.Cat21CreateAskConfirm,
        intent: {
          catId: CAT_ID,
          expectedCatIds: [CAT_ID],
          expectedInscriptionIds: [],
          priceSats: 50_000,
          paymentAddress: PAYMENT,
        },
      },
      {
        action: 'an accept',
        route: RouteUrls.Cat21AcceptBidConfirm,
        intent: { ...ACCEPT, bidPsbt: '70736274ff00' },
      },
    ];

    /** An inscription beside the cat, which neither request names. */
    function withInscription(outpoint: string): CatUtxoContent {
      const cat = catAlone(outpoint);
      return {
        ...cat,
        assets: [
          ...cat.assets,
          {
            kind: 'inscription',
            number: 8,
            inscriptionId: normalizeInscriptionId(`${'ab'.repeat(32)}i0`),
            satpoint: `${outpoint}:0`,
            sat: 5_000,
          },
        ],
      };
    }

    function error() {
      return shown('cat21-confirmation-error')?.textContent ?? null;
    }

    it.each(NAMED)(
      '$action allowed meanwhile is checked for what the request does not name',
      async ({ route, intent }) => {
        mocks.policy = { [ACCOUNT_KEY]: { ...LIMITS, ...NO_ACTION } };
        mocks.intent = intent;
        mocks.catContent.mockImplementation(outpoint => Promise.resolve(withInscription(outpoint)));
        await openAction(0, route);
        await waitFor(() => expect(error()).toBe(NOT_ALLOWED));
        await storedElsewhere(rootWith(EVERY_ACTION));
        await waitFor(() => expect(error()).toBeNull());
        await waitFor(() => expect(document.body.textContent).toContain('which is not named'));
        expect(held()).toBe(true);
      }
    );

    it.each(NAMED)(
      '$action no longer allowed is held, and its names count again once it is',
      async ({ route, intent }) => {
        mocks.policy = { [ACCOUNT_KEY]: { ...LIMITS, ...EVERY_ACTION } };
        mocks.intent = intent;
        await openAction(0, route);
        await waitFor(() => expect(held()).toBe(false));
        mocks.catContent.mockImplementation(outpoint => Promise.resolve(withInscription(outpoint)));
        await storedElsewhere(rootWith(NO_ACTION));
        await waitFor(() => expect(error()).toBe(NOT_ALLOWED));
        expect(held()).toBe(true);
        await storedElsewhere(rootWith(EVERY_ACTION));
        await waitFor(() => expect(error()).toBeNull());
        await waitFor(() => expect(document.body.textContent).toContain('which is not named'));
        expect(held()).toBe(true);
      }
    );

    it('an accept allowed meanwhile shows what it pays and asks what to confirm', async () => {
      // The service gives neither while the action is not allowed.
      let allowed = false;
      const proceeds = vi
        .spyOn(Cat21RpcService.prototype, 'acceptBidProceeds')
        .mockImplementation(() =>
          allowed ? { pricePaidSats: 21_000, sellerInputValueSats: CAT_SATS } : null
        );
      const request = vi
        .spyOn(Cat21RpcService.prototype, 'acceptBidConsentRequest')
        .mockImplementation(() => Promise.resolve(allowed ? UNREAD : null));
      try {
        mocks.policy = { [ACCOUNT_KEY]: { ...LIMITS, ...NO_ACTION } };
        mocks.intent = NAMED[1].intent;
        await openAction(0, RouteUrls.Cat21AcceptBidConfirm);
        await waitFor(() => expect(error()).toBe(NOT_ALLOWED));
        expect(shown('cat21-proceeds-line')).toBeNull();
        allowed = true;
        await storedElsewhere(rootWith(EVERY_ACTION));
        await waitFor(() => expect(shown('cat21-proceeds-line')).not.toBeNull());
        await waitFor(() =>
          expect(document.querySelector('[data-testid^="cat21-asset-consent"]')).not.toBeNull()
        );
        expect(held()).toBe(true);
        allowed = false;
        await storedElsewhere(rootWith(NO_ACTION));
        await waitFor(() => expect(shown('cat21-proceeds-line')).toBeNull());
      } finally {
        proceeds.mockRestore();
        request.mockRestore();
      }
    });
  });

  it('a limit lowered meanwhile holds the button once the window is back in front', async () => {
    mocks.policy = { [ACCOUNT_KEY]: { ...LIMITS, maxSpendPerActionSats: 100_000 } };
    await openAction();
    await waitFor(() => expect(held()).toBe(false));
    mocks.storedRoot = rootWith({ maxSpendPerActionSats: 200 });
    await backInTheWindow();
    await waitFor(() => expect(held()).toBe(true));
    expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_ACTION_LIMIT);
  });

  it('limits removed elsewhere hold nothing any more', async () => {
    await openAction();
    await waitFor(() => expect(held()).toBe(true));
    await storedElsewhere({ agentPolicy: { policies: {}, spentToday: {} } });
    await waitFor(() => expect(held()).toBe(false));
  });

  it.each([
    { stored: 'limits nobody can read', root: rootWith({ maxSpendPerActionSats: 'much' }) },
    { stored: 'nothing', root: undefined },
  ])('$stored in storage leaves the limits as they are', async ({ root }) => {
    await openAction();
    await waitFor(() => expect(held()).toBe(true));
    await storedElsewhere(root);
    await backInTheWindow();
    expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_ACTION_LIMIT);
    expect(held()).toBe(true);
  });

  it('a limit changed on this page after the stored one counts', async () => {
    await openAction();
    await storedElsewhere(rootWith({ maxSpendPerActionSats: 100_000 }));
    await waitFor(() => expect(held()).toBe(false));
    mocks.policy = { [ACCOUNT_KEY]: { ...LIMITS, maxSpendPerActionSats: 300 } };
    act(() => mocks.storeListeners.forEach(listener => listener()));
    await waitFor(() => expect(held()).toBe(true));
  });

  it('what was spent meanwhile counts once the window is back in front', async () => {
    mocks.policy = {
      [ACCOUNT_KEY]: { ...LIMITS, maxSpendPerActionSats: 100_000, dailyCapSats: 10_000 },
    };
    await openAction();
    await waitFor(() => expect(held()).toBe(false));
    await backInTheWindow();
    await waitFor(() => expect(mocks.connects).toBe(2));
    await answerLedger({ ok: true, sats: 10_000 });
    await waitFor(() => expect(held()).toBe(true));
    expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_DAILY_LIMIT);
  });

  it('a daily limit that is used up is free again once the day is over', async () => {
    vi.setSystemTime(new Date('2026-05-04T23:59:30Z'));
    mocks.policy = {
      [ACCOUNT_KEY]: { ...LIMITS, maxSpendPerActionSats: 100_000, dailyCapSats: 10_000 },
    };
    await openAction(10_000);
    await waitFor(() => expect(held()).toBe(true));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(mocks.connects).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await waitFor(() => expect(mocks.connects).toBe(2));
    await answerLedger({ ok: true, sats: 0 });
    await waitFor(() => expect(held()).toBe(false));
  });

  it.each([
    { changed: 'that limit is raised', sats: 0, raised: true },
    { changed: 'the day’s spend is another one', sats: 500, raised: false },
  ])('a click refused by a limit is free again once $changed', async ({ sats, raised }) => {
    mocks.policy = { [ACCOUNT_KEY]: { ...LIMITS, maxSpendPerActionSats: 100_000 } };
    await openAction();
    await waitFor(() => expect(held()).toBe(false));
    // The click's own fee came out above the one the dialog showed.
    const mint = vi.spyOn(Cat21RpcService.prototype, 'mint').mockResolvedValue({
      ok: false,
      value: { reason: 'policy-denied', detail: 'spend-above-action-cap: 100001 > 100000' },
    });
    fireEvent.click(approve());
    await waitFor(() =>
      expect(shown('cat21-confirmation-error')?.textContent).toBe(OVER_ACTION_LIMIT)
    );
    mint.mockRestore();
    await waitFor(() => expect(mocks.connects).toBe(2));
    expect(held()).toBe(true);
    await answerLedger({ ok: true, sats });
    if (raised) {
      expect(held()).toBe(true);
      await storedElsewhere(rootWith({ maxSpendPerActionSats: 200_000 }));
    }
    await waitFor(() => expect(held()).toBe(false));
    expect(shown('cat21-confirmation-error')).toBeNull();
  });
});

describe('the reason that holds the button now is the one shown', () => {
  const MAYBE_SENT =
    'The transaction may have been sent. Check your activity before you try again.';
  const OVER_ACTION = { maxSpendPerActionSats: 200, dailyCapSats: 100_000 };
  const WITHIN = { maxSpendPerActionSats: 100_000, dailyCapSats: 100_000 };

  /** The action's stand-in, put back after each case. */
  let run: MockInstance | undefined;

  function error() {
    return shown('cat21-confirmation-error')?.textContent ?? null;
  }

  function held() {
    return approve().hasAttribute('disabled');
  }

  /** Opens the dialog, with the client to run its reads again. */
  async function open(route?: string) {
    mocks.mode = 'manual';
    const client = renderRoute(undefined, route);
    await ledgerAsked();
    await answerLedger({ ok: true, sats: 0 });
    await everythingButTheLedgerIn();
    return client;
  }

  /** Clicks, and the action ends with this refusal. */
  async function clickEndsWith(
    action: 'mint' | 'transfer' | 'placeBid' | 'acceptBid',
    value: { reason: 'policy-denied' | 'result-unknown' | 'broadcast-failed'; detail: string }
  ) {
    const connects = mocks.connects;
    await waitFor(() => expect(held()).toBe(false));
    run = vi.spyOn(Cat21RpcService.prototype, action).mockResolvedValue({ ok: false, value });
    fireEvent.click(approve());
    await waitFor(() => expect(error()).not.toBeNull());
    await waitFor(() => expect(mocks.connects).toBe(connects + 1));
  }

  /** A mint whose cat would land on a coin with something nobody can place. */
  function landsOnUnplacedAsset() {
    mocks.scan.mockResolvedValue({
      verdict: 'has-assets',
      assets: {
        inscriptionIds: [`${'c3'.repeat(32)}i0`],
        runeNames: [],
        catIds: [],
        cats: [],
        catSat: null,
        rareSat: null,
        runeBalances: null,
        rareSats: [],
        incomplete: false,
      },
    });
    mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
  }

  function landingBox() {
    return document.querySelector('[data-testid="cat21-mint-landing-consent"] input');
  }

  async function previewAgain(client: QueryClient, key = 'cat21-funding-preview') {
    await act(async () => {
      void client.resetQueries({ queryKey: [key] });
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    policy(WITHIN);
    mocks.coins = [coin(90_000)];
  });

  afterEach(() => {
    run?.mockRestore();
    vi.useRealTimers();
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('after a transaction that may be out, tells only that and reads no coins', async () => {
    const client = await open();
    await waitFor(() => expect(held()).toBe(false));
    const reads = mocks.readCoins.mock.calls.length;
    await clickEndsWith('mint', { reason: 'result-unknown', detail: 'broadcast HTTP 502' });
    expect(error()).toBe(MAYBE_SENT);
    mocks.coins = [];
    await previewAgain(client);
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(mocks.readCoins).toHaveBeenCalledTimes(reads);
    expect(document.querySelectorAll('[data-testid^="cat21-funding"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid^="cat21-cost"]')).toHaveLength(0);
    expect(held()).toBe(true);
    expect(error()).toBe(MAYBE_SENT);
  });

  it('after a transfer that may be out, reads its coin no more', async () => {
    mocks.intent = { ...CAT_ACTION, recipient: RECIPIENT };
    mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
    const client = await open(RouteUrls.Cat21TransferConfirm);
    const tick = await waitFor(() => {
      const box = document.querySelector('[data-testid^="cat21-asset-consent"] input');
      if (!box) throw new Error('no box');
      return box;
    });
    fireEvent.click(tick);
    await clickEndsWith('transfer', { reason: 'result-unknown', detail: 'HTTP 502' });
    const reads = mocks.catContent.mock.calls.length;
    await previewAgain(client, 'cat21-cat-unit');
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(mocks.catContent).toHaveBeenCalledTimes(reads);
    expect(error()).toBe(MAYBE_SENT);
  });

  it.each([
    { held: 'a limit holds the button', limits: true },
    { held: 'the transaction may be out', limits: false },
  ])('an accept does not ask again what to confirm while $held', async ({ limits }) => {
    if (limits) policy({ allowedOperations: ['cat21_mint'] });
    else mocks.policy = {};
    mocks.intent = ACCEPT;
    const request = vi
      .spyOn(Cat21RpcService.prototype, 'acceptBidConsentRequest')
      .mockResolvedValue(UNREAD);
    try {
      const client = await open(RouteUrls.Cat21AcceptBidConfirm);
      const tick = await waitFor(() => {
        const box = document.querySelector('[data-testid^="cat21-asset-consent"] input');
        if (!box) throw new Error('no box');
        return box;
      });
      if (limits) {
        await waitFor(() => expect(error()).not.toBeNull());
      } else {
        fireEvent.click(tick);
        await clickEndsWith('acceptBid', { reason: 'result-unknown', detail: 'HTTP 502' });
      }
      const requests = request.mock.calls.length;
      if (!limits) await previewAgain(client, 'cat21-accept-consent-request');
      await act(() => vi.advanceTimersByTimeAsync(90_000));
      expect(request).toHaveBeenCalledTimes(requests);
      expect(held()).toBe(true);
    } finally {
      request.mockRestore();
    }
  });

  it('a limit read later does not take the place of a transaction that may be out', async () => {
    await open();
    await clickEndsWith('mint', { reason: 'result-unknown', detail: 'broadcast HTTP 502' });
    expect(shown('cat21-cost-line')).toBeNull();
    await answerLedger({ ok: true, sats: 100_000 });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(error()).toBe(MAYBE_SENT);
  });

  it('a confirmation asked for later does not take the place of a transaction that may be out', async () => {
    const client = await open();
    // The dialog reads its coin again while the action runs.
    let finish: (() => void) | undefined;
    run = vi.spyOn(Cat21RpcService.prototype, 'mint').mockImplementation(
      () =>
        new Promise(resolve => {
          finish = () =>
            resolve({ ok: false, value: { reason: 'result-unknown', detail: 'HTTP 502' } });
        })
    );
    await waitFor(() => expect(held()).toBe(false));
    fireEvent.click(approve());
    landsOnUnplacedAsset();
    await previewAgain(client);
    await waitFor(() => expect(landingBox()).not.toBeNull());
    await act(async () => {
      finish?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(error()).toBe(MAYBE_SENT));
    expect(landingBox()).toBeNull();
  });

  it('a bid that may be posted stays told beside the limit that holds the button', async () => {
    mocks.intent = BID;
    await open(RouteUrls.Cat21BuyConfirm);
    await clickEndsWith('placeBid', {
      reason: 'broadcast-failed',
      detail: 'bid-post-failed: network-error',
    });
    const maybePosted =
      'It is not certain that your bid reached the orderbook. Try again in 10 minutes.';
    expect(error()).toBe(maybePosted);
    await answerLedger({ ok: true, sats: 100_000 });
    await waitFor(() => expect(error()).toBe(`${maybePosted} ${OVER_DAILY_LIMIT}`));
  });

  it('a limit is told while a confirmation is open', async () => {
    policy(OVER_ACTION);
    landsOnUnplacedAsset();
    await open();
    await waitFor(() => expect(landingBox()).not.toBeNull());
    expect(error()).toBe(OVER_ACTION_LIMIT);
  });

  it('a click refused by a limit stays told when a confirmation opens after it', async () => {
    const client = await open();
    await clickEndsWith('mint', { reason: 'policy-denied', detail: 'spend-above-action-cap' });
    landsOnUnplacedAsset();
    await previewAgain(client);
    await waitFor(() => expect(landingBox()).not.toBeNull());
    expect(error()).toBe(OVER_ACTION_LIMIT);
  });

  it('a click refused by a limit is the one reason when the funds are gone as well', async () => {
    const client = await open();
    await clickEndsWith('mint', { reason: 'policy-denied', detail: 'spend-above-action-cap' });
    mocks.coins = [];
    const reads = mocks.readCoins.mock.calls.length;
    await previewAgain(client);
    await waitFor(() => expect(mocks.readCoins.mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(shown('cat21-funding-notice-checking')).toBeNull());
    expect(shown('cat21-funding-notice-insufficient')).toBeNull();
    expect(error()).toBe(OVER_ACTION_LIMIT);
    await answerLedger({ ok: true, sats: 0 });
    const readsOnce = mocks.readCoins.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(mocks.readCoins).toHaveBeenCalledTimes(readsOnce);
  });

  it('while the action runs, what it books is no reason', async () => {
    policy({ maxSpendPerActionSats: 100_000, dailyCapSats: 10_000 });
    await open();
    await waitFor(() => expect(held()).toBe(false));
    fireEvent.click(approve());
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'spent-today' }));
    await answerLedger({ ok: true, sats: 10_000 });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(error()).toBeNull();
  });

  it('while the action runs, the coin it spends is not told as missing', async () => {
    const client = await open();
    await waitFor(() => expect(held()).toBe(false));
    fireEvent.click(approve());
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }));
    mocks.coins = [];
    const reads = mocks.readCoins.mock.calls.length;
    await previewAgain(client);
    await waitFor(() => expect(mocks.readCoins.mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(shown('cat21-funding-notice-checking')).toBeNull());
    expect(shown('cat21-funding-notice-insufficient')).toBeNull();
    await answerLedger({ ok: false, reason: 'booking-unclear' });
    await waitFor(() => expect(shown('cat21-funding-notice-insufficient')).not.toBeNull());
  });

  it('reads no coins again while a limit holds the button, and does once it is raised', async () => {
    policy(OVER_ACTION);
    mocks.coins = [];
    await open();
    await waitFor(() => expect(error()).toBe(OVER_ACTION_LIMIT));
    await waitFor(() => expect(shown('cat21-funding-notice-checking')).toBeNull());
    const reads = mocks.readCoins.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(mocks.readCoins).toHaveBeenCalledTimes(reads);
    policy(WITHIN);
    act(() => mocks.storeListeners.forEach(listener => listener()));
    await waitFor(() => expect(shown('cat21-funding-notice-insufficient')).not.toBeNull());
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(mocks.readCoins.mock.calls.length).toBeGreaterThan(reads);
  });

  it('reads the cat’s coin not again either while a limit holds the button', async () => {
    policy({ ...OVER_ACTION, maxSpendPerActionSats: 200 });
    mocks.intent = BID;
    mocks.catContent.mockRejectedValue(new Error('ord: HTTP 503'));
    await open(RouteUrls.Cat21BuyConfirm);
    await waitFor(() => expect(error()).toBe(OVER_ACTION_LIMIT));
    await waitFor(() => expect(mocks.catContent).toHaveBeenCalled());
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    const reads = mocks.catContent.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(mocks.catContent).toHaveBeenCalledTimes(reads);
  });
});

describe('what the notice says when nothing covers', () => {
  const NO_FUNDS =
    'Not enough spendable Bitcoin to cover this action’s postage and network fee. Add funds to the payment address. This window finds them by itself once they are confirmed, so you can leave it open.';
  const COINS_NOT_READ =
    'Your coins could not be read. Check your connection. This window tries again by itself.';

  /** A coin at the payment address, too small to pay any action on its own unless said. */
  function heldCoin(id: string, value: number, address = PAYMENT): OwnedUtxo {
    return { txid: id.repeat(32), vout: 0, value, address, path: '', keyOrigin: '' };
  }

  function reason() {
    return shown('cat21-funding-notice-reason')?.textContent ?? null;
  }

  function heldBack() {
    return [...document.querySelectorAll('[data-testid="cat21-funding-notice-held-back"]')].map(
      line => line.textContent
    );
  }

  beforeEach(() => {
    mocks.policy = {};
  });

  afterEach(() => {
    vi.useRealTimers();
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it.each(FUNDED_ACTIONS)(
    'a deposit frees the button of a $action once it is confirmed, not before',
    async ({ route, intent }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mocks.intent = intent;
      mocks.inbound = [coin(90_000)];
      await openAction(0, route);
      await waitFor(() => expect(reason()).toBe(NO_FUNDS));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(reason()).toBe(NO_FUNDS);
      expect(approve().hasAttribute('disabled')).toBe(true);
      mocks.inbound = [];
      mocks.coins = [coin(90_000)];
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    }
  );

  it.each(FUNDED_ACTIONS)(
    'a failed read for a $action says the coins could not be read, not that funds are missing',
    async ({ route, intent }) => {
      mocks.intent = intent;
      mocks.previewRead = () => Promise.reject(new Error('funding-read-failed: offline'));
      await openAction(0, route);
      await waitFor(() => expect(reason()).toBe(COINS_NOT_READ));
      expect(shown('cat21-funding-notice-insufficient')).toBeNull();
      expect(approve().hasAttribute('disabled')).toBe(true);
    }
  );

  it.each(FUNDED_ACTIONS)(
    'a $action goes on without a click once the server answers again',
    async ({ route, intent }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mocks.intent = intent;
      mocks.coins = [coin(90_000)];
      mocks.previewRead = () => Promise.reject(new Error('funding-read-failed: offline'));
      await openAction(0, route);
      await waitFor(() => expect(reason()).toBe(COINS_NOT_READ));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(reason()).toBe(COINS_NOT_READ);
      mocks.previewRead = () => Promise.resolve();
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      expect(reason()).toBeNull();
      expect(mocks.asked).toEqual([expect.objectContaining({ kind: 'spent-today' })]);
      expect(mocks.broadcast).not.toHaveBeenCalled();
      expect(answers()).toEqual([]);
    }
  );

  it('while a limit holds the button the coins are not read again, and it does not say so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // The postage alone is over the limit, so it is known without the coins.
    policy({ maxSpendPerActionSats: 200, dailyCapSats: 100_000 });
    mocks.previewRead = () => Promise.reject(new Error('funding-read-failed: offline'));
    await openAction();
    await waitFor(() =>
      expect(reason()).toBe('Your coins could not be read. Check your connection, then try again.')
    );
    const reads = mocks.readCoins.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(mocks.readCoins).toHaveBeenCalledTimes(reads);
    policy({ dailyCapSats: 100_000 });
    act(() => mocks.storeListeners.forEach(listener => listener()));
    await waitFor(() => expect(reason()).toBe(COINS_NOT_READ));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(mocks.readCoins.mock.calls.length).toBeGreaterThan(reads);
  });

  it('a failed first read of the dialog says so too', async () => {
    mocks.fundingRead = () => Promise.reject(new Error('offline'));
    await openAction();
    await waitFor(() => expect(reason()).toBe(COINS_NOT_READ));
    expect(shown('cat21-funding-notice-insufficient')).toBeNull();
  });

  it('a read that fails later replaces the missing funds and what is kept back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.catCoins = [heldCoin('c1', 546)];
    await openAction();
    await waitFor(() => expect(reason()).toBe(NO_FUNDS));
    mocks.previewRead = () => Promise.reject(new Error('funding-read-failed: offline'));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(reason()).toBe(COINS_NOT_READ));
    expect(heldBack()).toEqual([]);
  });

  it.each(FUNDED_ACTIONS)(
    'names the sats a $action cannot use because they carry cats',
    async ({ route, intent }) => {
      mocks.intent = intent;
      mocks.catCoins = [heldCoin('c1', 546), heldCoin('c2', 700)];
      await openAction(0, route);
      await waitFor(() => expect(reason()).toBe(NO_FUNDS));
      expect(heldBack()).toEqual([
        `${formatSatAmount(1_246)} at the payment address are kept back because they carry cats.`,
      ]);
    }
  );

  it.each(FUNDED_ACTIONS)(
    'names the sats a $action cannot use because they could not be checked',
    async ({ route, intent }) => {
      mocks.intent = intent;
      mocks.uncheckedCoins = [heldCoin('d1', 800), heldCoin('d2', 700)];
      await openAction(0, route);
      await waitFor(() => expect(reason()).toBe(NO_FUNDS));
      expect(heldBack()).toEqual([
        `${formatSatAmount(1_500)} at the payment address are kept back because they could not be checked.`,
      ]);
    }
  );

  it('names both amounts apart, and no coin in both', async () => {
    mocks.catCoins = [heldCoin('c1', 546)];
    mocks.uncheckedCoins = [heldCoin('d1', 800)];
    await openAction();
    await waitFor(() => expect(reason()).toBe(NO_FUNDS));
    expect(heldBack()).toEqual([
      `${formatSatAmount(546)} at the payment address are kept back because they carry cats.`,
      `${formatSatAmount(800)} at the payment address are kept back because they could not be checked.`,
    ]);
  });

  describe('several coins, each too small alone', () => {
    const ONE_COIN =
      'One coin has to pay for the whole action, so your deposit has to cover it on its own.';
    const ELSEWHERE = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';
    /** At this rate a mint's or a transfer's fee is above one of the coins below. */
    const DEAR = { feeRate: 50 };
    // A bid is priced once a coin covers the price and the cat's coin, without the fee.
    const PRICED = 21_000 + CAT_SATS + 100;
    const SMALL_COINS = [
      { ...FUNDED_ACTIONS[0], fee: DEAR, small: 5_000, tiny: 1_000, enough: 90_000 },
      { ...FUNDED_ACTIONS[1], fee: DEAR, small: 5_000, tiny: 1_000, enough: 90_000 },
      { ...FUNDED_ACTIONS[2], fee: {}, small: PRICED, tiny: 1, enough: 90_000 },
    ];

    function oneCoin() {
      return shown('cat21-funding-notice-one-coin')?.textContent ?? null;
    }

    it.each(SMALL_COINS)(
      'a $action they cover together says that one coin pays',
      async ({ route, intent, fee, small }) => {
        mocks.intent = { ...intent, ...fee };
        mocks.coins = [heldCoin('a1', small), heldCoin('a2', small)];
        await openAction(0, route);
        await waitFor(() => expect(reason()).toBe(NO_FUNDS));
        expect(oneCoin()).toBe(ONE_COIN);
        expect(approve().hasAttribute('disabled')).toBe(true);
      }
    );

    it.each(SMALL_COINS)(
      'a $action they do not cover together either says nothing of it',
      async ({ route, intent, fee, small, tiny }) => {
        mocks.intent = { ...intent, ...fee };
        mocks.coins = [heldCoin('a1', small), heldCoin('a2', tiny)];
        await openAction(0, route);
        await waitFor(() => expect(reason()).toBe(NO_FUNDS));
        expect(oneCoin()).toBeNull();
      }
    );

    it.each(SMALL_COINS)(
      'a $action one of them covers alone is free to approve, without it',
      async ({ route, intent, fee, small, enough }) => {
        mocks.intent = { ...intent, ...fee };
        mocks.coins = [heldCoin('a1', small), heldCoin('a2', enough)];
        await openAction(0, route);
        await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
        expect(oneCoin()).toBeNull();
      }
    );

    it.each([
      { coins: 'a kept-back cat coin', set: () => (mocks.catCoins = [heldCoin('c1', 5_000)]) },
      { coins: 'a coin not checked', set: () => (mocks.uncheckedCoins = [heldCoin('d1', 5_000)]) },
      {
        coins: 'a coin at another address',
        set: () => (mocks.coins = [...mocks.coins, heldCoin('a2', 5_000, ELSEWHERE)]),
      },
    ])('$coins does not count towards what the free coins cover', async ({ set }) => {
      mocks.intent = { ...FUNDED_ACTIONS[0].intent, ...DEAR };
      mocks.coins = [heldCoin('a1', 5_000)];
      set();
      await openAction();
      await waitFor(() => expect(reason()).toBe(NO_FUNDS));
      expect(oneCoin()).toBeNull();
    });

    it('stands before what is kept back', async () => {
      mocks.intent = { ...FUNDED_ACTIONS[0].intent, ...DEAR };
      mocks.coins = [heldCoin('a1', 5_000), heldCoin('a2', 5_000)];
      mocks.catCoins = [heldCoin('c1', 546)];
      await openAction();
      await waitFor(() => expect(heldBack()).toHaveLength(1));
      const line = shown('cat21-funding-notice-one-coin');
      const kept = shown('cat21-funding-notice-held-back');
      if (!line || !kept) throw new Error('a line is missing');
      expect(isBefore(line, kept)).toBe(true);
    });
  });

  describe('what else sits on a kept-back cat coin', () => {
    const CATS_ALONE = `${formatSatAmount(546)} at the payment address are kept back because they carry cats.`;
    const CATS_AND_MORE = `${formatSatAmount(546)} at the payment address are kept back because they carry cats and other assets.`;
    const ONLY_A_CAT = {
      inscriptionIds: [],
      runeNames: [],
      catIds: [CAT_ID],
      cats: [{ catId: CAT_ID, number: 7, sat: null }],
      catSat: null,
      rareSat: null,
      runeBalances: null,
      rareSats: [],
      incomplete: false,
    };

    it.each([
      { asset: 'an inscription', found: { inscriptionIds: [`${'ab'.repeat(32)}i0`] } },
      { asset: 'a rune', found: { runeNames: ['UNCOMMON•GOODS'] } },
      {
        asset: 'a rare sat',
        found: {
          rareSats: [{ sat: '5000', offset: 0, block: 1, kind: 'uncommon' }],
        } satisfies Partial<UtxoAssetDetail>,
      },
      {
        asset: 'an inscription on a coin not checked to the end',
        found: { inscriptionIds: [`${'ab'.repeat(32)}i0`], incomplete: true },
      },
    ])('names other assets beside the cat: $asset', async ({ found }) => {
      mocks.catCoins = [heldCoin('c1', 546)];
      mocks.scan.mockResolvedValue({
        verdict: 'has-assets',
        assets: { ...ONLY_A_CAT, ...found },
      });
      await openAction();
      await waitFor(() => expect(heldBack()).toEqual([CATS_AND_MORE]));
    });

    it('finds them on the second coin too, with the sats of both', async () => {
      mocks.catCoins = [heldCoin('c1', 546), heldCoin('c2', 700)];
      mocks.scan.mockImplementation(outpoint =>
        Promise.resolve({
          verdict: 'has-assets',
          assets: { ...ONLY_A_CAT, runeNames: outpoint.startsWith('c2') ? ['UNCOMMON•GOODS'] : [] },
        })
      );
      await openAction();
      await waitFor(() =>
        expect(heldBack()).toEqual([
          `${formatSatAmount(1_246)} at the payment address are kept back because they carry cats and other assets.`,
        ])
      );
    });

    it('names cats alone when nothing else is on the coin', async () => {
      mocks.catCoins = [heldCoin('c1', 546)];
      mocks.scan.mockResolvedValue({ verdict: 'has-assets', assets: ONLY_A_CAT });
      await openAction();
      await waitFor(() => expect(mocks.scan).toHaveBeenCalledWith(`${'c1'.repeat(32)}:0`));
      await everythingButTheLedgerIn();
      expect(heldBack()).toEqual([CATS_ALONE]);
    });

    it('names the cats while the rest could not be read', async () => {
      mocks.catCoins = [heldCoin('c1', 546)];
      mocks.scan.mockRejectedValue(new Error('ord: HTTP 503'));
      await openAction();
      await waitFor(() => expect(mocks.scan).toHaveBeenCalled());
      await everythingButTheLedgerIn();
      expect(heldBack()).toEqual([CATS_ALONE]);
    });

    it('a small free coin with an inscription is not kept back, and a coin not checked is not read', async () => {
      mocks.coins = [heldCoin('a1', 546)];
      mocks.uncheckedCoins = [heldCoin('d1', 800)];
      mocks.scan.mockResolvedValue({
        verdict: 'has-assets',
        assets: { ...ONLY_A_CAT, catIds: [], cats: [], inscriptionIds: [`${'ab'.repeat(32)}i0`] },
      });
      await openAction();
      await waitFor(() => expect(reason()).toBe(NO_FUNDS));
      await everythingButTheLedgerIn();
      expect(heldBack()).toEqual([
        `${formatSatAmount(800)} at the payment address are kept back because they could not be checked.`,
      ]);
      expect(mocks.scan).not.toHaveBeenCalled();
    });

    it('is not read while another coin pays', async () => {
      mocks.coins = [coin(90_000)];
      mocks.catCoins = [heldCoin('c1', 546)];
      await openAction();
      await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
      expect(new Set(mocks.scan.mock.calls.flat())).toEqual(new Set([`${'a1'.repeat(32)}:0`]));
    });

    it('reads the coin once, however often the coins are read again', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mocks.catCoins = [heldCoin('c1', 546)];
      mocks.scan.mockResolvedValue({ verdict: 'has-assets', assets: ONLY_A_CAT });
      await openAction();
      await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(1));
      const reads = mocks.readCoins.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(90_000));
      expect(mocks.readCoins.mock.calls.length).toBeGreaterThan(reads);
      expect(mocks.scan).toHaveBeenCalledTimes(1);
    });
  });

  it('says nothing is kept back when nothing is, or only elsewhere', async () => {
    mocks.catCoins = [heldCoin('c1', 546, ORDINALS)];
    await openAction();
    await waitFor(() => expect(reason()).toBe(NO_FUNDS));
    expect(heldBack()).toEqual([]);
  });

  it('a kept-back coin that covers on its own is offered, and no funds are asked for', async () => {
    mocks.catCoins = [heldCoin('c1', 90_000)];
    mocks.scan.mockResolvedValue({
      verdict: 'has-assets',
      assets: {
        inscriptionIds: [],
        runeNames: [],
        catIds: [CAT_ID],
        cats: [{ catId: CAT_ID, number: 7, sat: null }],
        catSat: null,
        rareSat: null,
        runeBalances: null,
        rareSats: [],
        incomplete: false,
      },
    });
    await openAction();
    await waitFor(() => expect(shown('cat21-funding-picker')).not.toBeNull());
    expect(document.body.textContent).not.toContain('Add funds');
    expect(heldBack()).toEqual([]);
  });

  it('a coin that covers but could not be checked asks for no funds either', async () => {
    mocks.uncheckedCoins = [heldCoin('d1', 90_000)];
    mocks.scan.mockRejectedValue(new Error('ord: HTTP 503'));
    await openAction();
    await waitFor(() => expect(shown('cat21-funding-picker')).not.toBeNull());
    expect(document.body.textContent).not.toContain('Add funds');
    expect(approve().hasAttribute('disabled')).toBe(true);
  });
});

describe('a limit gives one answer before the click, at the click and at the booking', () => {
  const FUNDS = 90_000;
  const TIP = { address: RECIPIENT, value: 3_000 };
  const ACTIONS = [
    { name: 'a mint to another address', intent: { recipient: RECIPIENT, feeRate: 5 } },
    { name: 'a mint to the own ordinals address', intent: { recipient: ORDINALS, feeRate: 5 } },
    { name: 'a mint with a tip', intent: { recipient: ORDINALS, feeRate: 5, tip: TIP } },
    {
      name: 'a mint with a tip to the own payment address',
      intent: { recipient: RECIPIENT, feeRate: 5, tip: { ...TIP, address: PAYMENT } },
    },
    {
      name: 'a transfer',
      route: RouteUrls.Cat21TransferConfirm,
      intent: { ...CAT_ACTION, recipient: RECIPIENT },
    },
    { name: 'a bid', route: RouteUrls.Cat21BuyConfirm, intent: BID },
  ];

  /** The service worker's booking of what the page asks to sign, under `limits`. */
  async function bookingOf(request: unknown, limits: AgentPolicy | undefined) {
    if (!isCat21SpendRequest(request) || request.kind !== 'book-manual') {
      throw new Error('the page asked for no booking');
    }
    const stored = new Map<string, unknown>();
    const signer = createBackgroundSigner({
      keyAccess: {
        readAccountPublic: () => Promise.reject(new Error('not read for a manual booking')),
        withAccountKeys: () => Promise.reject(new Error('not opened for a manual booking')),
      },
      ledger: createSpendLedger({
        local: {
          get: key => Promise.resolve(stored.has(key) ? { [key]: stored.get(key) } : {}),
          set: items => {
            for (const [key, value] of Object.entries(items)) stored.set(key, value);
            return Promise.resolve();
          },
        },
        now: () => new Date(),
      }),
      expected: () => ({ accountId: ACCOUNT_KEY, network: 'mainnet' }),
      policy: () => Promise.resolve(limits),
      checkedPolicy: null,
      coinAddresses: () => request.coinAddresses,
      spentAmong: () => Promise.resolve(new Map()),
      now: () => Date.now(),
    });
    return signer.bookManualSpend(
      hex.decode(request.psbtHex),
      request.inputIndexes,
      request.account
    );
  }

  function limitsOf(maxSpendPerActionSats: number): AgentPolicy {
    return {
      enabled: true,
      maxSpendPerActionSats,
      dailyCapSats: 100_000,
      maxFeeRateSatPerVbyte: 50,
      floorPriceSatsPerCat: 0,
      allowedCounterparties: [],
    };
  }

  async function openUnder(limit: number, action: (typeof ACTIONS)[number]) {
    cleanup();
    mocks.ledger = null;
    mocks.connects = 0;
    mocks.policy = { [ACCOUNT_KEY]: limitsOf(limit) };
    mocks.intent = action.intent;
    mocks.coins = [coin(FUNDS)];
    // A bid is for someone else's cat.
    mocks.catAddress = action.route === RouteUrls.Cat21BuyConfirm ? RECIPIENT : ORDINALS;
    await openAction(0, action.route);
    await waitFor(() => expect(shown('cat21-cost-line')).not.toBeNull());
  }

  /** Clicks, and answers what the page then asks to have booked. */
  async function askedAtClick() {
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    fireEvent.click(approve());
    await waitFor(() => expect(mocks.ledger?.request).toMatchObject({ kind: 'book-manual' }));
    const request = mocks.ledger?.request;
    await answerLedger({ ok: false, reason: 'read-failed' });
    return request;
  }

  it.each(ACTIONS)('$name: the booked spend passes, one sat less is refused', async action => {
    await openUnder(100_000, action);
    const request = await askedAtClick();
    const spend = await bookingOf(request, undefined);
    expect(spend).toBeGreaterThan(0);

    // At the exact spend: free before the click, through the click, booked.
    await openUnder(spend, action);
    const again = await askedAtClick();
    expect(await bookingOf(again, limitsOf(spend))).toBe(spend);

    // One sat below: held before the click, and refused at the booking.
    await openUnder(spend - 1, action);
    await waitFor(() =>
      expect(shown('cat21-confirmation-error')?.textContent).toContain('per-action spending limit')
    );
    expect(approve().hasAttribute('disabled')).toBe(true);
    await expect(bookingOf(again, limitsOf(spend - 1))).rejects.toThrow('over-limit');
  });

  it('a mint to the own payment address is answered by the click, not held as a limit', async () => {
    mocks.policy = { [ACCOUNT_KEY]: limitsOf(100_000) };
    mocks.intent = { recipient: PAYMENT, feeRate: 5 };
    mocks.coins = [coin(FUNDS)];
    await openAction();
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    expect(shown('cat21-confirmation-error')).toBeNull();
    fireEvent.click(approve());
    await waitFor(() =>
      expect(shown('cat21-confirmation-error')?.textContent).toBe(
        'This sends to your own address. Choose another recipient.'
      )
    );
    expect(mocks.asked).not.toContainEqual(expect.objectContaining({ kind: 'book-manual' }));
  });

  it('an ask spends nothing: a limit of 0 sats lets it through all the way', async () => {
    mocks.policy = { [ACCOUNT_KEY]: limitsOf(0) };
    mocks.intent = {
      catId: CAT_ID,
      expectedCatIds: [CAT_ID],
      expectedInscriptionIds: [],
      priceSats: 50_000,
      paymentAddress: PAYMENT,
    };
    await openAction(0, RouteUrls.Cat21CreateAskConfirm);
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    fireEvent.click(approve());
    await act(() => Promise.resolve());
    expect(mocks.asked).not.toContainEqual(expect.objectContaining({ kind: 'book-manual' }));
  });
});

describe('a coin that arrives only frees the button', () => {
  /** What the page asked the service worker's ledger, in order. */
  function asked(): string[] {
    return mocks.asked.map(request =>
      typeof request === 'object' && request !== null && 'kind' in request
        ? String(request.kind)
        : 'unknown'
    );
  }

  function booked() {
    return asked().filter(kind => kind === 'book-manual');
  }

  /** The wallet's signer: the same transaction with a witness on its input. */
  function signed(psbt: Uint8Array) {
    const tx = btc.Transaction.fromPSBT(psbt);
    tx.updateInput(0, { finalScriptWitness: [new Uint8Array(71), new Uint8Array(33)] }, true);
    return Promise.resolve(tx);
  }

  afterEach(() => vi.useRealTimers());

  it('signs, books and sends nothing by itself, and exactly once after one click', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    policy({ dailyCapSats: 100_000 });
    mocks.sign.mockImplementation(signed);
    mocks.broadcast.mockImplementation(() => Promise.resolve(new Response('ab'.repeat(32))));
    await openAction();
    await waitFor(() => expect(shown('cat21-funding-notice-insufficient')).not.toBeNull());

    mocks.coins = [coin(90_000)];
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(approve().hasAttribute('disabled')).toBe(false));
    await act(() => vi.advanceTimersByTimeAsync(65_000));
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(mocks.broadcast).not.toHaveBeenCalled();
    expect(asked()).toEqual(['spent-today']);

    mocks.answersLedger = true;
    fireEvent.click(approve());
    await waitFor(() => expect(mocks.broadcast).toHaveBeenCalled());
    await act(() => vi.advanceTimersByTimeAsync(65_000));
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
    expect(booked()).toEqual(['book-manual']);
  });
});
