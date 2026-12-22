//
// This file is the entrypoint to the extension's background script
// https://developer.chrome.com/docs/extensions/mv3/architecture-overview/#background_script
/* HACK -- Cat21: Stacks off in cat21-wallet. First import, so the guard is in
   place before any other module of the service worker is evaluated: no request
   of it reaches Hiro, BNS v2, Gamma or Sanity (see stacks-switched-off.ts). */
import '@shared/install-stacks-switch-off';

import type { AgentPolicy } from 'ordpool-sdk/core';

import type { BitcoinNetworkModes } from '@leather.io/models';
import { bitcoinClient } from '@leather.io/query';
import type { RpcRequests } from '@leather.io/rpc';
import {
  coinSats,
  getCat21OrdApiClient,
  getOrdpoolFeeRatesClient,
  getUtxosService,
} from '@leather.io/services';

import { listenForSessionDurationPort } from '@shared/analytics/session-duration-tracking';
import { CAT21_SPEND_PORT } from '@shared/cat21-spend-messages';
import { tellingSpends } from '@shared/cat21/after-broadcast';
import { fetchCatById } from '@shared/cat21/cat21-ord-cats';
import type { CoinAddresses } from '@shared/cat21/coin-addresses';
import { logger } from '@shared/logger';
import { CONTENT_SCRIPT_PORT, type LegacyMessageFromContentScript } from '@shared/message-types';
import { warnUsersAboutDevToolsDangers } from '@shared/utils/dev-tools-warning-log';

import {
  broadcastViaBitcoinApi,
  catFunding,
  toBidNetwork,
} from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';

import { queueAnalyticsRequest } from './background-analytics';
import { resolveAcceptBid } from './cat21/accept-bid-resolver';
import { type AgentCallCoins, createAgentCoins, heldAt } from './cat21/agent-coins';
import { runAutonomousCat21Call } from './cat21/background-agent-call';
import { makeBackgroundProbeStateCache } from './cat21/background-probe-state';
import {
  type ExpectedAccount,
  createBackgroundSigner,
  keyAccessOn,
  readPublicAccount,
} from './cat21/background-signer';
import {
  ordContentPorts,
  orderbookReads,
  postBidWithSession,
  publishAskWithSession,
} from './cat21/cat21-deps-io';
import { isOwnExtensionPageSender } from './cat21/cat21-result-bus';
import { decodeWalletProbeState } from './cat21/decode-wallet-probe-state';
import { initBackgroundServices } from './cat21/init-background-services';
import { installCat21NmhAgent } from './cat21/install-cat21-nmh-agent';
import { keepScans } from './cat21/kept-scans';
import { makeReadOnlyProbeWires } from './cat21/make-read-only-probe-wires';
import { answerCat21SpendPort } from './cat21/manual-spend-booking';
import { readIsUnspent } from './cat21/outspend-read';
import { createSpendLedger } from './cat21/spend-ledger';
import { initContextMenuActions } from './init-context-menus';
import { internalBackgroundMessageHandler } from './messaging/internal-methods/message-handler';
import {
  handleLegacyExternalMethodFormat,
  isLegacyMessage,
} from './messaging/legacy/legacy-external-message-handler';
import { rpcMessageHandler } from './messaging/rpc-message-handler';
import { originatingFrameOf, triggerRequestPopupWindowOpen } from './messaging/rpc-request-utils';
import { initAddressMonitor } from './monitors/address-monitor';

// HACK -- Cat21 (MV3 listener-ordering rule): every chrome.runtime
// listener is registered at the TOP of this module, BEFORE any
// side-effect-having boot code (installCat21NmhAgent,
// initContextMenuActions, etc.). MV3 re-evaluates the SW module on
// each wake-up; listeners must be in place when the first inbound
// event arrives. See the deferred installCat21NmhAgent() below for
// the second half of the contract.

// Listen for connection to the content-script - port for two-way communication.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== CONTENT_SCRIPT_PORT) return;

  port.onMessage.addListener((message: LegacyMessageFromContentScript | RpcRequests, port) => {
    /* HACK -- Cat21: a request is answered only to the document that sent it, so a sender
     * without a documentId, a frameId or a tab is dropped (`originatingFrameOf`). Original:
    if (!port.sender?.tab?.id)
      return logger.error('Message reached background script without a corresponding tab');
    */
    if (!originatingFrameOf(port.sender))
      return logger.error(
        'Message reached background script without a corresponding tab, frame or document'
      );

    // Chromium/Firefox discrepancy
    const originUrl = port.sender?.origin ?? port.sender?.url;

    if (!originUrl)
      return logger.error('Message reached background script without a corresponding origin');

    // Legacy JWT format messages
    if (isLegacyMessage(message)) {
      void handleLegacyExternalMethodFormat(message, port);
      return;
    }

    // TODO:
    // Here we'll handle all messages using the rpc style comm method
    // For now all messages are handled as legacy format
    void rpcMessageHandler(message, port);
  });
});

// HACK -- Cat21: the popup's spend questions come over their own port, so only
// the spend ledger answers them (a broadcast message would also reach every
// open extension page, each of which answers any message), and the ledger
// answers only our own extension pages (`answerCat21SpendRequest`).
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== CAT21_SPEND_PORT) return;
  answerCat21SpendPort(port, {
    isOwnPage: s => isOwnExtensionPageSender(isSenderLike(s) ? s : undefined, chrome.runtime.id),
    readRoot: readPersistedRoot,
    // A person's signature is only booked; the signer asks its coins nothing.
    signerFor: (expected, readPolicy, checkedPolicy, coinAddresses) =>
      signerOnLedger(expected, readPolicy, checkedPolicy, coinAddresses, agentCoins.startCall()),
    spentToday: accountId => spendLedger.spentToday(accountId),
    noteSpend: (attempt, outcome) => agentCoins.settle(attempt, outcome),
    spentSince: (outpoint, since) => agentCoins.spentSince(outpoint, since),
  });
});

//
// Events from the extension frames script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  void internalBackgroundMessageHandler(message, sender, sendResponse);
  // Listener fn must return `true` to indicate the response will be async
  return true;
});

chrome.runtime.onInstalled.addListener(async details => {
  if (details.reason === 'install' && process.env.WALLET_ENVIRONMENT !== 'testing') {
    await chrome.tabs.create({
      url: chrome.runtime.getURL(`index.html`),
    });
  }
});

initContextMenuActions();
warnUsersAboutDevToolsDangers();

// Cat21 NMH agent surface (Path 3, MCP host calls). This background
// module opens the connectNative port, routes read-only probes inline,
// runs autonomous cat21_* here with no window (`runAutonomous` below),
// and relays manual cat21_* through the popup-side Cat21RpcService via
// `triggerRequestPopupWindowOpen`. Idempotent — no-op when the host
// is unreachable (the lifecycle backs off and "gives up" without
// throwing, so a missing native-messaging-host registration just
// silently surfaces as "MCP host not connected" to agents).
const cat21ProbeStateCache = makeBackgroundProbeStateCache({
  storage: chrome.storage.local,
  onChanged: chrome.storage.onChanged,
  decode: decodeWalletProbeState,
});
cat21ProbeStateCache.bootstrap().catch(e => {
  logger.error('cat21 probe-state bootstrap failed: ', e);
});
// HACK -- Cat21: the services the agent surface reads through (cat21-ord, and
// the read tools) come from the services container, which the popup builds for
// itself; the service worker builds its own, on the network the stored wallet
// state names.
initBackgroundServices(() => cat21ProbeStateCache.read().networkConfiguration);
// HACK -- Cat21: the agent's spend ledger, one per service worker, so every
// booking of every call goes through its one queue.
const spendLedger = createSpendLedger({ local: chrome.storage.local, now: () => new Date() });
// HACK -- Cat21: key access on this worker's storage areas.
const keyAccess = keyAccessOn({ session: chrome.storage.session, local: chrome.storage.local });
// HACK -- Cat21: orderbook session tokens of the agent's bids, kept in this
// worker's memory (a token is a bearer capability for the orderbook, no key).
const orderbookSessions = new Map<string, string>();
const orderbookSessionStorage = {
  getItem: (key: string) => orderbookSessions.get(key) ?? null,
  setItem: (key: string, value: string) => {
    orderbookSessions.set(key, value);
  },
  removeItem: (key: string) => {
    orderbookSessions.delete(key);
  },
};

// HACK -- Cat21: the stored redux root, read per call.
async function readPersistedRoot(): Promise<unknown> {
  return (await chrome.storage.local.get('persist:root'))['persist:root'];
}

// HACK -- Cat21: the background signer for one account on this worker's
// ledger, its policy read by `readPolicy`, its coins' addresses by
// `coinAddresses` and the spent ones by `coins` each time it asks.
function signerOnLedger(
  expected: ExpectedAccount,
  readPolicy: () => Promise<AgentPolicy | undefined>,
  checkedPolicy: AgentPolicy | null,
  coinAddresses: () => CoinAddresses,
  coins: AgentCallCoins
) {
  return createBackgroundSigner({
    keyAccess,
    ledger: spendLedger,
    expected: () => expected,
    policy: accountId =>
      accountId === expected.accountId ? readPolicy() : Promise.resolve(undefined),
    checkedPolicy,
    coinAddresses,
    spentAmong: outpoints => coins.spentAmong(outpoints),
    now: () => Date.now(),
  });
}

// HACK -- Cat21: the payment account's coins a cat action funds from, from the
// same UTXO service the popup reads: `available` plus the held-back
// `protected` coins, cat-bearing or not checked by the cat probe
// (`catFunding`), at the payment address alone. Any of them may carry an inscription,
// rune, rare sat or cat; the SDK core's funding scan (`classifyOutpoint`,
// `recommendFunding`) names what is on each coin and auto-selects only a
// clean one.
// The service worker has no HTTP cache: a successful read serves the agent for
// 30 s or until a broadcast, the agent's or the popup's; a failed one rejects
// and is never replaced by the earlier state (`agent-utxo-cache.ts`). The coins
// those broadcasts spent are left out of every read (`agent-coins.ts`).
const agentCoins = createAgentCoins({
  scan: ({ fingerprint, descriptor }) =>
    getUtxosService().getDescriptorUtxos(fingerprint, descriptor),
  area: chrome.storage.session,
  now: () => Date.now(),
  isUnspent: outpoint =>
    readIsUnspent(
      cat21ProbeStateCache.read().networkConfiguration.chain.bitcoin.bitcoinUrl,
      outpoint
    ),
});
async function readCatFunding(fingerprint: string, descriptor: string, paymentAddress: string) {
  const utxos = await agentCoins.read({ fingerprint, descriptor });
  return { ...catFunding(utxos, paymentAddress), held: heldAt(utxos, paymentAddress) };
}
// HACK -- Cat21: the same read as `wallet_status` reports it, where a coin with
// a cat or one the probe could not check is not spendable, and what is held back.
async function readPaymentCoinSats(fingerprint: string, descriptor: string, address: string) {
  const utxos = await agentCoins.read({ fingerprint, descriptor });
  return { ...coinSats(utxos, address), held: heldAt(utxos, address) };
}

// HACK -- Cat21: a sender in the shape the own-page check reads.
function isSenderLike(value: unknown): value is { id?: string; url?: string } {
  return typeof value === 'object' && value !== null;
}

// HACK -- Cat21: one autonomous agent call, run here with no window
// (`runAutonomousCat21Call`): the stored wallet state, the background signer
// with the ledger, and the same services and indexes the popup reads.
/**
 * How long the cat21-ord read of a `cat21_accept_bid` may take, as long as a
 * orderbook read (`cat21-deps-io.ts`): it runs in the autonomous queue, so a read
 * that never answers must not hold the calls behind it.
 */
const CAT21_ORD_READ_TIMEOUT_MS = 10_000;

// HACK -- Cat21: one scan per coin at another address, whatever number of calls
// ask for it; the refusals that name those coins are the only ones to.
const scanOtherCoin = keepScans((network: BitcoinNetworkModes, outpoint: string) =>
  ordContentPorts(network).classifyOutpoint(outpoint)
);

function runAutonomous(request: Parameters<typeof runAutonomousCat21Call>[0]) {
  return runAutonomousCat21Call(request, {
    isUnlocked: () => keyAccess.isUnlocked(),
    readRoot: readPersistedRoot,
    startCall: () => agentCoins.startCall(),
    signerFor: signerOnLedger,
    spentToday: accountId => spendLedger.spentToday(accountId),
    // Read now, not from a cache: a cat that moved is checked where it is.
    fetchCat: catId => fetchCatById(getCat21OrdApiClient(), catId, { skipCache: true }),
    readFunding: readCatFunding,
    contentPorts: ordContentPorts,
    scanOtherCoin,
    feeRates: () => getOrdpoolFeeRatesClient().fetchBitcoinFeeRates(),
    broadcaster: (network, coins) =>
      tellingSpends(
        broadcastViaBitcoinApi(rawHex =>
          bitcoinClient({
            networkName: network.chain.bitcoin.bitcoinNetwork,
            basePath: network.chain.bitcoin.bitcoinUrl,
          }).transactionsApi.broadcastTransaction(rawHex)
        ),
        {
          hold: attempt => coins.hold(attempt),
          settle: async (attempt, outcome) => void (await agentCoins.settle(attempt, outcome)),
        }
      ),
    bidPoster: session => postBidWithSession({ ...session, storage: orderbookSessionStorage }),
    askPublisher: session =>
      publishAskWithSession({
        ...session,
        ord: getCat21OrdApiClient(),
        storage: orderbookSessionStorage,
      }),
  });
}

// HACK -- Cat21 (defer NMH boot off the SW critical path): wiring
// `installCat21NmhAgent` inline at module init breaks the dapp's
// `chrome.runtime.connect({name:'content-script'})` flow under
// headless-xvfb Chromium. Symptom: CS dispatches getAddresses,
// SW never delivers the port message to its onConnect listener,
// the approval popup never spawns, the dapp's
// `Cat21Provider.request(...)` Promise hangs.
//
// Bisect (2026-06-25):
//   - Wallet commit b48d77f7f (2026-06-19) wired installCat21NmhAgent
//     at SW boot. Last green ordpool e2e: 2026-06-17 14:45.
//     First red: 2026-06-19 — same day b48d77f7f landed.
//   - Run 28153103778 (wallet HEAD 8ea3b0b8d, installCat21NmhAgent
//     commented out): GREEN. Full mint roundtrip including popup
//     approval flow.
//   - Run 28154386200 (wallet HEAD 6716baf7f, this setTimeout(0)
//     wrapper): GREEN.
//
// Why setTimeout(0) fixes it: connectNative('space.cat21.wallet') starts
// a synchronous-from-Chrome's-perspective NMH host lookup. Until
// that lookup completes (or fails fast on "host not installed"),
// the SW's port-routing pipeline doesn't drain new content-script
// connects. Deferring to the next macrotask lets the SW finish
// processing the initial event-queue (including any queued
// content-script `port.connect`) before initiating the native-host
// lookup. NMH is Path 3 (opportunistic MCP-bot bridge); it's fine
// to come up one tick later — no agent is connected at SW boot
// anyway.
setTimeout(() => {
  installCat21NmhAgent({
    connectNative: chrome.runtime.connectNative.bind(chrome.runtime),
    storage: chrome.storage.session,
    onMessage: chrome.runtime.onMessage,
    triggerPopupOpen: triggerRequestPopupWindowOpen,
    getState: cat21ProbeStateCache.read,
    subscribeToState: cat21ProbeStateCache.subscribe,
    readOnlyProbes: makeReadOnlyProbeWires({
      isUnlocked: () => keyAccess.isUnlocked(),
      readRoot: readPersistedRoot,
      readAccount: expected => readPublicAccount(keyAccess, expected),
      spentToday: accountId => spendLedger.spentToday(accountId),
      paymentCoinSats: readPaymentCoinSats,
      cat21OrdClient: getCat21OrdApiClient(),
      feeRates: () => getOrdpoolFeeRatesClient().fetchBitcoinFeeRates({ skipCache: true }),
      orderbook: orderbookReads(),
    }),
    // cat21-result-bus integrity check: accept only messages from one of
    // our own extension pages (isOwnExtensionPageSender: our id and our
    // origin). A page in the agent's popup window has a tab too.
    verifyResultBusSender: sender => isOwnExtensionPageSender(sender, chrome.runtime.id),
    runAutonomous,
    // cat21_accept_bid: the cat's coin from cat21-ord (uncached), the bids on
    // it from the orderbook, the network as the orderbook names it.
    resolveAcceptBid: payload =>
      resolveAcceptBid(payload, {
        walletNetwork: async () => {
          const network = decodeWalletProbeState(await readPersistedRoot()).bitcoinNetwork;
          if (network === null) throw new Error('The wallet is on no known network.');
          return toBidNetwork(network);
        },
        catSatpoint: async catId => {
          try {
            const cat = await fetchCatById(getCat21OrdApiClient(), catId, {
              skipCache: true,
              signal: AbortSignal.timeout(CAT21_ORD_READ_TIMEOUT_MS),
            });
            return cat.satpoint;
          } catch {
            throw new Error(
              `cat21-ord did not answer for ${catId} in time or does not know it: take the id from list_cats and try again`
            );
          }
        },
        bidsOnOutpoint: (txid, vout) => orderbookReads().bidsOnOutpoint(txid, vout),
      }),
    onHostNotInstalled: () => logger.info('cat21 NMH host not installed — Path 3 disabled'),
  });
}, 0);

initAddressMonitor().catch(e => {
  logger.error('Unable to Initialise Address Monitor: ', e);
});

listenForSessionDurationPort({
  onSessionEnd(sessionMetadata) {
    void queueAnalyticsRequest('user_session_complete', sessionMetadata);
  },
});
