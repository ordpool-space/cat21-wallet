/**
 * The IO halves of `Cat21RpcDeps` that the popup's deps (`useCat21RpcDeps`)
 * and the background's agent calls (`runAutonomousCat21Call`) share, so a
 * person and an agent read the same indexes and post bids the same way.
 */
import { type CatUtxoContentPort, inspectCatUtxoViaOrd, parseCatId } from 'ordpool-sdk/core';

import type { BitcoinNetworkModes } from '@leather.io/models';

import type { SpentCoinRefusal } from '@shared/cat21/spent-coin-refusals';

import { buildCreateAskRequest } from '@app/common/cat21-orderbook/build-create-ask-request';
import {
  postBidToCat21Orderbook,
  publishCat21Ask,
} from '@app/common/cat21-orderbook/cat21-orderbook-client';
import {
  ASK_NOT_POSTED,
  BID_MAYBE_POSTED,
  CAT21_ORDERBOOK_BASE_URL,
  Cat21AskPublishError,
  type Cat21OrderbookPublishState,
  postFailureText,
} from '@app/common/cat21-orderbook/cat21-orderbook.types';
import {
  clearCat21Session,
  getOrCreateCat21Session,
} from '@app/common/cat21-orderbook/cat21-session';
import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import { contentIndexEndpoints } from '@app/features/plain-send-coins/content-index-endpoints';
import { readContentWithinLimit } from '@app/features/plain-send-coins/content-read-signal';
import { toBidNetwork } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import { resolveAskBundle } from '@app/pages/cat21-create-ask/publish-to-orderbook.helper';

import type { Cat21RpcDeps } from './cat21-rpc.service';

/**
 * The two content reads, from full ord (inscriptions, runes, rare sats) and
 * cat21-ord (cats):
 *   - `classifyOutpoint`: the four-class funding-safety scan, the last line of
 *     defence in autonomous mode (no confirmation dialog). A non-2xx from
 *     either index REJECTS, so the core never auto-picks the coin; the
 *     clean/has-assets/reject decision (reject: nothing found on an output
 *     the indexes have not caught up to or whose rarity is unknown) is the
 *     SDK's `contentScanVerdictOf` (`classifyOutpointAt`). Never
 *     catch-and-return-clean.
 *   - `catUtxoContent`: what sits on a cat UTXO (every cat and ord inscription
 *     with its satpoint, and the runes). The SDK refuses to move a coin with
 *     anything on another sat than the cat; a failed read rejects and is
 *     refused as unknown content, never read as "only the cat".
 */
export function ordContentPorts(
  network: BitcoinNetworkModes
): Pick<Cat21RpcDeps, 'classifyOutpoint' | 'catUtxoContent'> {
  // The network's indexes and its content-scan setting; a network without
  // them rejects every read, so no coin there is read as clean.
  function indexes() {
    const endpoints = contentIndexEndpoints(network);
    if (endpoints == null) throw new Error(`no content index for ${network}`);
    return endpoints;
  }
  const catUtxoContent: CatUtxoContentPort = {
    inspectCatUtxo: async (outpoint: string) =>
      readContentWithinLimit('cat-coin', outpoint, signal =>
        inspectCatUtxoViaOrd(outpoint, { ...indexes(), signal })
      ),
  };
  return {
    // The scan the plain send runs too (`classifyOutpointAt`).
    classifyOutpoint: async (outpoint: string) => classifyOutpointAt(outpoint, indexes()),
    catUtxoContent,
  };
}

type SessionStorage = Parameters<typeof clearCat21Session>[1];

/** What a post to the orderbook needs beside its request; `T` is what is posted. */
interface OrderbookSession<T> {
  /** Signs the session message with the ordinals key. */
  signBip322(message: string): Promise<string>;
  /** Caches the token per address: the popup's localStorage, or the service worker's memory. */
  storage?: SessionStorage;
  /** The caller's own check, asked right before every POST; a rejection posts nothing. */
  confirmPost(posted: T): Promise<void>;
}

type PostResult = Awaited<
  ReturnType<typeof publishCat21Ask> | ReturnType<typeof postBidToCat21Orderbook>
>;

/**
 * One post under a session for `address`, the only place an ask or a bid leaves
 * from. A cached token the orderbook rejects (expired, rotated) is cleared, a
 * fresh one signed, and the POST made once more. Signing and the first POST take
 * time, so `confirmPost` is asked before each POST, never once for both.
 */
async function postUnderSession<T, R extends PostResult>(
  session: OrderbookSession<T>,
  {
    posted,
    address,
    post,
    onStep,
  }: {
    posted: T;
    address: string;
    post(headers: Awaited<ReturnType<typeof getOrCreateCat21Session>>): Promise<R>;
    onStep?(step: 'signing-session' | 'posting'): void;
  }
): Promise<R> {
  const { storage } = session;
  async function attempt() {
    onStep?.('signing-session');
    const headers = await getOrCreateCat21Session({
      address,
      signBip322: message => session.signBip322(message),
      storage,
    });
    onStep?.('posting');
    await session.confirmPost(posted);
    return post(headers);
  }
  const first = await attempt();
  if (first.ok || first.error.code !== 'session-rejected') return first;
  clearCat21Session(address, storage);
  return attempt();
}

/**
 * The session-authenticated bid POST to the orderbook. The SIGHASH_ALL sigs
 * commit the funds (the backend verifies them cryptographically), and a
 * session token proves control of the buyer's ordinals address so the bid can
 * only be filed under an address this wallet owns. Translates the wallet's
 * coarse network label to the bid DTO's enum via `toBidNetwork`
 * (mainnet⇒mainnet, regtest⇒regtest, any other⇒testnet3), so a regtest bid
 * matches a BACKEND_NETWORK=regtest backend. Throws on rejection so the
 * service's try/catch maps it to a typed 'broadcast-failed' denial.
 */
export function postBidWithSession(
  session: OrderbookSession<Parameters<Cat21RpcDeps['postBid']>[0]>
): Cat21RpcDeps['postBid'] {
  return async postArgs => {
    const request = {
      network: toBidNetwork(postArgs.network),
      catTxid: postArgs.catTxid,
      catVout: postArgs.catVout,
      cats: postArgs.cats,
      headlineCatNumber: postArgs.headlineCatNumber,
      bidSats: postArgs.bidSats,
      buyerOrdinalsAddress: postArgs.buyerOrdinalsAddress,
      buyerPaymentAddress: postArgs.buyerPaymentAddress,
      sellerPaymentAddress: postArgs.sellerPaymentAddress,
      psbtBase64: postArgs.psbtBase64,
    };
    const result = await postUnderSession(session, {
      posted: postArgs,
      address: postArgs.buyerOrdinalsAddress,
      post: headers => postBidToCat21Orderbook({ request, headers }),
    });
    if (!result.ok) {
      throw new Error(postFailureText(result.error, BID_MAYBE_POSTED));
    }
  };
}

/**
 * How long one orderbook read may take. The MCP host gives a read tool call 60 s
 * (`MUTATION_TIMEOUT_MS`), and an `orderbook_bids` page makes its orderbook reads in
 * waves of 4, so one slow read gives up well inside a call.
 */
const ORDERBOOK_READ_TIMEOUT_MS = 10_000;

/** The steps of an ask publish, for a screen that shows them. */
type AskPublishStep = Extract<
  Cat21OrderbookPublishState,
  { step: 'resolving' | 'signing-session' | 'posting' }
>['step'];

/** The ask a publish sends, as the service and the sell form name it. */
interface AskToPublish {
  /** The ask's network tag, as the orderbook validates it against its deployment. */
  network: 'mainnet' | 'testnet3' | 'testnet4' | 'signet' | 'regtest';
  catId: string;
  sellerUtxo: { txid: string; vout: number };
  priceSats: number;
  paymentAddress: string;
  /** The seller's ordinals address: the session identity and the cat's owner. */
  ordinalsAddress: string;
}

/**
 * Refuses an ask whose cat coin a broadcast of this wallet spent, or may have:
 * cat21-ord names the coin until that transaction confirms, so an ask would
 * offer a cat that is gone. `refusalFor` answers the refusal of a coin, null for
 * a free one, and rejects when nobody can tell, which refuses too. The agent, the
 * popup and the sell form check the coin through it, with the same words.
 */
export function askCoinCheck(refusalFor: (outpoint: string) => Promise<SpentCoinRefusal | null>) {
  return async ({ txid, vout }: AskToPublish['sellerUtxo']): Promise<void> => {
    let code: SpentCoinRefusal | null;
    try {
      code = await refusalFor(`${txid}:${vout}`);
    } catch {
      code = 'spent-coins-unreadable';
    }
    if (code) throw new Cat21AskPublishError({ code, detail: ASK_NOT_POSTED[code] });
  };
}

/**
 * The session-authenticated ask POST to the orderbook, the one pipeline the
 * sell form and `cat21_create_ask` share:
 *
 *   1. `resolving`: the headline cat number and the live bundle on the
 *      seller's coin from cat21-ord (`resolveAskBundle`).
 *   2. `signing-session`: a session token for the ordinals address, signed
 *      with BIP-322 over the wallet's own fixed message (cached per address).
 *   3. `posting`: `confirmPost`, then the POST; a session the orderbook rejects
 *      is cleared, signed afresh and both are done once more (`postUnderSession`).
 *
 * Resolves the headline cat number; rejects with the orderbook's error code (and
 * detail) when the ask is not published. `onStep` reports each step.
 */
export function askPublisher(
  session: OrderbookSession<AskToPublish> & {
    /** cat21-ord, for the headline number and the live bundle (`getCat21OrdApiClient()`). */
    ord: Parameters<typeof resolveAskBundle>[0];
    onStep?(step: AskPublishStep): void;
  }
) {
  return async function publishAsk(ask: AskToPublish): Promise<{ catNumber: number }> {
    session.onStep?.('resolving');
    const { headlineNumber, bundleCatNumbers } = await resolveAskBundle(session.ord, {
      catId: parseCatId(ask.catId),
      sellerUtxo: ask.sellerUtxo,
    });
    const request = buildCreateAskRequest({
      catNumber: headlineNumber,
      bundleCatNumbers,
      askSats: ask.priceSats,
      paymentAddress: ask.paymentAddress,
      ordinalsAddress: ask.ordinalsAddress,
      catTxid: ask.sellerUtxo.txid,
      catVout: ask.sellerUtxo.vout,
      network: ask.network,
    });
    const result = await postUnderSession(session, {
      posted: ask,
      address: request.ordinalsAddress,
      post: headers => publishCat21Ask({ request, headers }),
      onStep: step => session.onStep?.(step),
    });
    if (!result.ok) {
      throw new Cat21AskPublishError(result.error);
    }
    return { catNumber: request.catNumber };
  };
}

/**
 * The service's `publishAsk` port over `askPublisher`: the coarse
 * network label of the account context becomes the ask's network tag.
 */
export function publishAskWithSession(
  session: Omit<Parameters<typeof askPublisher>[0], 'onStep'>
): Cat21RpcDeps['publishAsk'] {
  const publish = askPublisher(session);
  return async args => {
    await publish({ ...args, network: toBidNetwork(args.network) });
  };
}

/**
 * The orderbook's public reads the agent's `orderbook_asks` and `orderbook_bids`
 * tools need, as raw JSON for `make-read-only-probe-wires.ts` to validate
 * (it keeps structured, checked fields only, never free text). A non-2xx
 * answer rejects with its status.
 */
export function orderbookReads() {
  async function getJson(path: string): Promise<unknown> {
    // An orderbook that never answers would hold slots of the read tools' shared
    // request gate and stall the cat21-ord reads waiting behind them.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ORDERBOOK_READ_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${CAT21_ORDERBOOK_BASE_URL}${path}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
    } catch {
      throw new Error(
        controller.signal.aborted
          ? `The orderbook did not answer within ${ORDERBOOK_READ_TIMEOUT_MS / 1000} s: try again later.`
          : 'The orderbook could not be reached: try again later.'
      );
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw new Error(`The orderbook answered HTTP ${response.status}: try again later.`);
    }
    // A fixed message: a parser error quotes the body, which is Orderbook text.
    try {
      return await response.json();
    } catch {
      throw new Error('The orderbook sent an answer that is not JSON: try again later.');
    }
  }
  return {
    /** `GET /api/v1/asks/:itemsPerPage/:currentPage`, the open orderbook. */
    asksPage(itemsPerPage: number, page: number): Promise<unknown> {
      return getJson(`/api/v1/asks/${itemsPerPage}/${page}`);
    },
    /** `GET /api/v1/bids/outpoint/:catTxid/:catVout`, every open bid on one cat coin. */
    bidsOnOutpoint(txid: string, vout: number): Promise<unknown> {
      return getJson(`/api/v1/bids/outpoint/${txid}/${vout}`);
    },
  };
}
