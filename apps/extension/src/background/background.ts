//
// This file is the entrypoint to the extension's background script
// https://developer.chrome.com/docs/extensions/mv3/architecture-overview/#background_script
/* HACK -- Cat21: Stacks off in cat21-wallet. First import, so the guard is in
   place before any other module of the service worker is evaluated: no request
   of it reaches Hiro, BNS v2, Gamma or Sanity (see stacks-switched-off.ts). */
import '@shared/install-stacks-switch-off';

import type { AgentPolicy } from 'ordpool-sdk/core';

import { defaultNetworksKeyedById } from '@leather.io/models';
import type { RpcRequests } from '@leather.io/rpc';
import {
  getCat21OrdApiClient,
  getOrdpoolFeeRatesClient,
  getUtxosService,
} from '@leather.io/services';

import { listenForSessionDurationPort } from '@shared/analytics/session-duration-tracking';
import { CAT21_LIMITS_PORT } from '@shared/cat21-limits-messages';
import { CAT21_SPEND_PORT } from '@shared/cat21-spend-messages';
import { fetchCatById } from '@shared/cat21/cat21-ord-cats';
import { createKeptBids } from '@shared/cat21/kept-bids';
import { SEND_PORT } from '@shared/cat21/send-messages';
import type { SendOrder } from '@shared/cat21/send-order';
import { logger } from '@shared/logger';
import { CONTENT_SCRIPT_PORT, type LegacyMessageFromContentScript } from '@shared/message-types';
// HACK -- Cat21: see readPersistedRoot.
import { unlockedSession } from '@shared/storage/goes-with-wallet';
import { storedWalletId } from '@shared/storage/wallet-of-window';
import { warnUsersAboutDevToolsDangers } from '@shared/utils/dev-tools-warning-log';

import { forgetCoinOrder } from '@app/features/plain-send-coins/classify-coin';
import { catFundingCoins, toBidNetwork } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';

import { queueAnalyticsRequest } from './background-analytics';
import { resolveAcceptBid } from './cat21/accept-bid-resolver';
import { createAgentCheckSignals } from './cat21/agent-check-signals';
import { createAgentLimits } from './cat21/agent-limits';
import { createAgentUtxoCache } from './cat21/agent-utxo-cache';
import { answerCat21LimitsPort } from './cat21/answer-limits-port';
import { type AgentKeptBid, runAutonomousCat21Call } from './cat21/background-agent-call';
import { makeBackgroundProbeStateCache } from './cat21/background-probe-state';
import {
  type ExpectedAccount,
  createBackgroundSigner,
  keyAccessOn,
  lockOldSession,
  readPublicAccount,
} from './cat21/background-signer';
import {
  ordContentPorts,
  orderbookReads,
  postBidWithSession,
  publishAskWithSession,
} from './cat21/cat21-deps-io';
import { isOwnExtensionPageSender } from './cat21/cat21-result-bus';
import { decodeWalletProbeState, storedNetworkOf } from './cat21/decode-wallet-probe-state';
import { initBackgroundServices } from './cat21/init-background-services';
import { installCat21NmhAgent } from './cat21/install-cat21-nmh-agent';
import { makeReadOnlyProbeWires } from './cat21/make-read-only-probe-wires';
import { answerCat21SpendPort } from './cat21/manual-spend-booking';
import { createOneAtATime } from './cat21/one-at-a-time';
import { assertOrderInUse } from './cat21/order-in-use';
import {
  readCoinSpend,
  readCoinSpenders,
  readTransaction,
  readWhereabouts,
} from './cat21/outspend-read';
import { createOwnSends } from './cat21/own-sends';
import { fetchCat21Request } from './cat21/popup-bridge';
import { postTransaction } from './cat21/post-transaction';
import { answerSendPort } from './cat21/send-port';
import { createNoteTransaction, createSendTransaction } from './cat21/send-transaction';
import { createSentTransactions } from './cat21/sent-transactions';
import { accountsWithSpend, createSpendLedger } from './cat21/spend-ledger';
import { createSpentCoins } from './cat21/spent-coins';
import { readKnownRoot } from './cat21/stored-root';
import { createWalletChangeMark } from './cat21/wallet-change-mark';
import { initContextMenuActions } from './init-context-menus';
import { answerClosedRequests, answerReturnedDocument } from './messaging/answer-closed-request';
// HACK -- Cat21: see orderbookSessions.
import { forgetWithWallet } from './messaging/internal-methods/end-wallet';
import { internalBackgroundMessageHandler } from './messaging/internal-methods/message-handler';
import {
  handleLegacyExternalMethodFormat,
  isLegacyMessage,
} from './messaging/legacy/legacy-external-message-handler';
import { rpcMessageHandler } from './messaging/rpc-message-handler';
import {
  getOriginFromPort,
  originatingFrameOf,
  triggerRequestPopupWindowOpen,
} from './messaging/rpc-request-utils';
import { askLockWith } from './messaging/undelivered-answers';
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

  // HACK -- Cat21: a page the person went back to hears what was answered meanwhile.
  const frame = originatingFrameOf(port.sender);
  const origin = getOriginFromPort(port);
  if (frame && origin) answerReturnedDocument(frame, origin);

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
    isOwnPage: s => isOwnExtensionPageSender(isSenderLike(s) ? s : undefined, chrome.runtime),
    readRoot: readPersistedRoot,
    readLimits: accountId => agentLimits.readFor(accountId),
    signerFor: signerOnLedger,
    transportOf: async requestId =>
      (await fetchCat21Request(chrome.storage.session, requestId))?.transport ?? null,
    spentToday: accountId => spendLedger.spentToday(accountId),
  });
});

// HACK -- Cat21: what a window has to send, over a port of its own as well, and
// from our own pages only (`answerSendPort`).
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== SEND_PORT) return;
  answerSendPort(port, {
    isOwnPage: s => isOwnExtensionPageSender(isSenderLike(s) ? s : undefined, chrome.runtime),
    sendTransaction,
    noteTransaction,
    coins: spentCoins,
    sent: sentTransactions,
    ownSends,
    networkOf: sendDeps.networkOf,
  });
});

// HACK -- Cat21: the pages read and save the spending limits over a port of their own,
// answered here and only to our own extension pages.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== CAT21_LIMITS_PORT) return;
  answerCat21LimitsPort(port, {
    isOwnPage: s => isOwnExtensionPageSender(isSenderLike(s) ? s : undefined, chrome.runtime),
    limits: agentLimits,
  });
});

// HACK -- Cat21: what was kept for the site of a request in case its window closes.
answerClosedRequests();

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
// HACK -- Cat21: the agent's signed bids that are not posted, or not surely. The port of the
// native host keeps this worker alive while an agent is connected.
const agentKeptBids = createKeptBids<AgentKeptBid>();
// HACK -- Cat21: tells an agent call whether the stored wallet changed while it was read.
const walletChangeMark = createWalletChangeMark({
  onChanged: chrome.storage.onChanged,
  limitsChanges: () => agentLimits.changeCount(),
});
// HACK -- Cat21: an agent call's coin checks end with a lock or a change of account.
const agentCheckSignals = createAgentCheckSignals({
  onChanged: chrome.storage.onChanged,
  walletState: cat21ProbeStateCache,
  forgetKeptBids: () => agentKeptBids.forgetAll(),
  forgetCoinOrder,
});
// HACK -- Cat21: the services the agent surface reads through (cat21-ord, and
// the read tools) come from the services container, which the popup builds for
// itself; the service worker builds its own, on the network the stored wallet
// state names.
initBackgroundServices(() => cat21ProbeStateCache.read().networkConfiguration);
// HACK -- Cat21: the agent's spend ledger, one per service worker, so every
// booking of every call goes through its one queue.
// The saves of the limits run in the same order, so limits hold while a spend is booked.
const limitsAndSpendInTurn = createOneAtATime();
const spendLedger = createSpendLedger({
  local: chrome.storage.local,
  now: () => new Date(),
  oneAtATime: limitsAndSpendInTurn,
});
// HACK -- Cat21: the spending limits, one writer per service worker.
const agentLimits = createAgentLimits({
  local: chrome.storage.local,
  session: chrome.storage.session,
  oneAtATime: limitsAndSpendInTurn,
  accountsWithSpend: () => accountsWithSpend(chrome.storage.local),
});
// HACK -- Cat21: the one queue of the session records that are written together.
const sessionRecordsInTurn = createOneAtATime();
// HACK -- Cat21: the coins this wallet's transactions spend, one per service
// worker, so every check and note goes through its one queue. Each coin is
// asked for at the built-in server of its own network.
const spentCoins = createSpentCoins({
  area: chrome.storage.session,
  inTurn: sessionRecordsInTurn,
  now: () => Date.now(),
  readSpend: (network, question) =>
    readCoinSpend(defaultNetworksKeyedById[network].chain.bitcoin.bitcoinUrl, question),
  // Who spends the coins of a request is asked where the request is for.
  readSpenders: readCoinSpenders,
  networkOf: readStoredNetwork,
});
// HACK -- Cat21: key access on this worker's storage areas.
const keyAccess = keyAccessOn({ session: unlockedSession, local: chrome.storage.local });
// HACK -- Cat21: what this wallet sent itself and nobody knows the outcome of, in the same
// queue as the notes of the coins, since both are written together.
const ownSends = createOwnSends({
  area: chrome.storage.session,
  inTurn: sessionRecordsInTurn,
  now: () => Date.now(),
  coins: spentCoins,
  readWhereabouts: (network, question) =>
    readWhereabouts(defaultNetworksKeyedById[network].chain.bitcoin.bitcoinUrl, question),
  readTransaction: (network, txid) =>
    readTransaction(defaultNetworksKeyedById[network].chain.bitcoin.bitcoinUrl, txid),
  readUnlockId: () => keyAccess.readUnlockId(),
});
// HACK -- Cat21: a session whose unlock has no id is locked once (`lockSessionWithoutId`).
lockOldSession(chrome.storage.session).catch((err: unknown) => {
  logger.error('A session without an unlock id was not locked', err);
});
// HACK -- Cat21: a locked wallet stores no answer for a site.
askLockWith(() => keyAccess.isUnlocked());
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
// HACK -- Cat21: they go with the wallet they were signed for.
forgetWithWallet(() => orderbookSessions.clear());

// HACK -- Cat21: the stored redux root, read per call.
async function readPersistedRoot(): Promise<unknown> {
  return (await chrome.storage.local.get('persist:root'))['persist:root'];
}

// HACK -- Cat21: the network the wallet has stored under this id, read per call.
async function readStoredNetwork(id: string) {
  return storedNetworkOf(await readPersistedRoot(), id);
}

// HACK -- Cat21: the bytes of what this wallet sent, for the fee dialog. They go with
// the wallet that signed them.
const sentTransactions = createSentTransactions({
  area: chrome.storage.session,
  inTurn: sessionRecordsInTurn,
  readWalletId: storedWalletId,
  readRoot: readPersistedRoot,
  networkOf: readStoredNetwork,
});

// HACK -- Cat21: the one way a bitcoin transaction leaves this worker, one per
// worker, so the same transaction asked for twice at a time is sent once.
const sendDeps = {
  coins: spentCoins,
  networkOf: readStoredNetwork,
  conditions: [
    (order: SendOrder) =>
      assertOrderInUse(order, {
        readUnlockId: () => keyAccess.readUnlockId(),
        readWalletId: storedWalletId,
        readRoot: readPersistedRoot,
      }),
  ],
};
const sendTransaction = createSendTransaction({
  ...sendDeps,
  ownSends,
  post: postTransaction,
  keepSent: (attempt, rawTx) => sentTransactions.keep(attempt, rawTx),
});
// HACK -- Cat21: the coins this wallet signed for in a transaction somebody else sends.
const noteTransaction = createNoteTransaction(sendDeps);

// HACK -- Cat21: the background signer for one account on this worker's
// ledger, its policy read by `readPolicy` each time it asks.
function signerOnLedger(
  expected: ExpectedAccount,
  readPolicy: () => Promise<AgentPolicy | undefined>,
  checkedPolicy: AgentPolicy | null
) {
  return createBackgroundSigner({
    keyAccess,
    ledger: spendLedger,
    mayBeOut: txid => spentCoins.mayBeOut(txid),
    expected: () => expected,
    policy: accountId =>
      accountId === expected.accountId ? readPolicy() : Promise.resolve(undefined),
    checkedPolicy,
    now: () => Date.now(),
  });
}

// HACK -- Cat21: the payment account's coins a cat action funds from, from the
// same UTXO service the popup reads: `available` plus the held-back
// `protected` coins, cat-bearing or not checked by the cat probe
// (`catFundingCoins`). Any of them may carry an inscription,
// rune, rare sat or cat; the SDK core's funding scan (`classifyOutpoint`,
// `recommendFunding`) names what is on each coin and auto-selects only a
// clean one.
// The service worker has no HTTP cache: a successful read serves the agent for
// 30 s, a failed one rejects and is never replaced by the earlier state
// (`agent-utxo-cache.ts`).
const agentUtxoCache = createAgentUtxoCache({
  read: ({ fingerprint, descriptor }: { fingerprint: string; descriptor: string }) =>
    getUtxosService().getDescriptorUtxos(fingerprint, descriptor),
  keyOf: ({ fingerprint, descriptor }) => `${fingerprint} ${descriptor}`,
  now: () => Date.now(),
});
async function readAvailableUtxos(fingerprint: string, descriptor: string) {
  const utxos = await agentUtxoCache.get({ fingerprint, descriptor });
  return catFundingCoins(utxos);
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

function runAutonomous(request: Parameters<typeof runAutonomousCat21Call>[0]) {
  const checksSignal = agentCheckSignals.forCall();
  return runAutonomousCat21Call(request, {
    isUnlocked: () => keyAccess.isUnlocked(),
    readUnlockId: () => keyAccess.readUnlockId(),
    readWalletId: storedWalletId,
    readRoot: readPersistedRoot,
    changeMark: walletChangeMark,
    readLimits: accountId => agentLimits.readFor(accountId),
    signerFor: signerOnLedger,
    spentToday: accountId => spendLedger.spentToday(accountId),
    spentBeside: (accountId, bookingId) => spendLedger.spentBeside(accountId, bookingId),
    // Read now, not from a cache: a cat that moved is checked where it is.
    fetchCat: catId => fetchCatById(getCat21OrdApiClient(), catId, { skipCache: true }),
    availableUtxos: readAvailableUtxos,
    touchedAmong: outpoints => spentCoins.touchedAmong(outpoints),
    contentPorts: network => ordContentPorts(network, () => checksSignal),
    earlierTries: ownSends,
    sendTransaction,
    noteTransaction,
    bidPoster: session => postBidWithSession({ ...session, storage: orderbookSessionStorage }),
    keptBids: agentKeptBids,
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
      readLimits: accountId => agentLimits.readFor(accountId),
      readAccount: expected => readPublicAccount(keyAccess, expected),
      spentToday: accountId => spendLedger.spentToday(accountId),
      accountCoins: async (fingerprint, descriptor) => {
        const utxos = await agentUtxoCache.get({ fingerprint, descriptor });
        return { choice: catFundingCoins(utxos), outbound: utxos.outbound };
      },
      classifyOutpoint: (network, outpoint, signal) =>
        ordContentPorts(network, () => signal).classifyOutpoint(outpoint),
      checksSignal: () => agentCheckSignals.forCall(),
      touchedAmong: outpoints => spentCoins.touchedAmong(outpoints),
      cat21OrdClient: getCat21OrdApiClient(),
      feeRates: () => getOrdpoolFeeRatesClient().fetchBitcoinFeeRates({ skipCache: true }),
      orderbook: orderbookReads(),
    }),
    // cat21-result-bus integrity check: accept only messages from one of
    // our own extension pages (isOwnExtensionPageSender: our id and our
    // origin). A page in the agent's popup window has a tab too.
    verifyResultBusSender: sender => isOwnExtensionPageSender(sender, chrome.runtime),
    runAutonomous,
    // cat21_accept_bid: the cat's coin from cat21-ord (uncached), the bids on
    // it from the orderbook, the network as the orderbook names it.
    resolveAcceptBid: payload =>
      resolveAcceptBid(payload, {
        walletNetwork: async () => {
          const network = decodeWalletProbeState(
            await readKnownRoot(readPersistedRoot)
          ).bitcoinNetwork;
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
