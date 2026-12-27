/**
 * The IO halves of `Cat21RpcDeps` that the popup's deps (`useCat21RpcDeps`)
 * and the background's agent calls (`runAutonomousCat21Call`) share, so a
 * person and an agent read the same indexes and post bids the same way.
 */
import {
  type CatUtxoContentPort,
  type UtxoClassification,
  checkSessionValidity,
  inspectCatUtxoViaOrd,
  parseCatId,
} from 'ordpool-sdk/core';

import {
  type BitcoinChainConfig,
  type BitcoinNetwork,
  type BitcoinNetworkModes,
  requireServerFor,
} from '@leather.io/models';

import {
  BidPostError,
  CLOCK_IS_WRONG,
  EARLIER_BID_MAY_BE_POSTED,
  createBidAttempt,
  isSignInRefusal,
} from '@shared/cat21/bid-refusals';
import type { BidTries } from '@shared/cat21/kept-bids';
import { ASK_IS_OPEN } from '@shared/cat21/outcome-unknown';

import { buildCreateAskRequest } from '@app/common/cat21-orderbook/build-create-ask-request';
import {
  postBidToCat21Orderbook,
  publishCat21Ask,
} from '@app/common/cat21-orderbook/cat21-orderbook-client';
import {
  Cat21AskPublishError,
  type Cat21OrderbookPublishState,
  type Cat21SessionHeaders,
  type SignedSoFar,
} from '@app/common/cat21-orderbook/cat21-orderbook.types';
import {
  type SessionOwner,
  clearCat21Session,
  getOrCreateCat21Session,
} from '@app/common/cat21-orderbook/cat21-session';
import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import { contentIndexEndpoints } from '@app/features/plain-send-coins/content-index-endpoints';
import { toBidNetwork } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import { resolveAskBundle } from '@app/pages/cat21-create-ask/publish-to-orderbook.helper';

import type { Cat21RpcDeps } from './cat21-rpc.service';

/** The network whose coins are read: which indexes, and the bitcoin API that knows what is spent. */
export type CoinReadNetwork = Pick<BitcoinChainConfig, 'mode' | 'bitcoinUrl'>;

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
 *     refused as unknown content, never read as "only the cat". The bitcoin
 *     API of the network is asked too whether the coin is spent: a spent one
 *     is refused as spent, and no answer is a failed read.
 *
 * `callerSignal` says whether the caller still wants the scan: aborted (the
 * dialog is gone, the wallet locked, the account changed), a coin still
 * waiting for its check is not checked and the scan rejects. A scan that names
 * its own signal ends with that one instead.
 */
export function ordContentPorts(
  network: CoinReadNetwork,
  callerSignal: () => AbortSignal | undefined
): Pick<Cat21RpcDeps, 'classifyOutpoint' | 'catUtxoContent'> {
  const catUtxoContent: CatUtxoContentPort = {
    inspectCatUtxo: async (outpoint: string) =>
      inspectCatUtxoViaOrd(outpoint, {
        ...indexesOf(network.mode),
        esploraApiUrl: network.bitcoinUrl,
      }),
  };
  return {
    // The scan the plain send runs too (`classifyOutpointAt`).
    classifyOutpoint: async (outpoint: string, signal = callerSignal()) =>
      classifyOutpointOn(network.mode, outpoint, signal),
    catUtxoContent,
  };
}

/** The network's indexes; without them every read rejects, so no coin there is read as clean. */
function indexesOf(mode: BitcoinNetworkModes) {
  const endpoints = contentIndexEndpoints(mode);
  if (endpoints == null) throw new Error(`no content index for ${mode}`);
  return endpoints;
}

/** The scan of one coin, `classifyOutpoint` of `ordContentPorts`, which asks the indexes alone. */
export async function classifyOutpointOn(
  mode: BitcoinNetworkModes,
  outpoint: string,
  signal: AbortSignal | undefined
): Promise<UtxoClassification> {
  return classifyOutpointAt(outpoint, indexesOf(mode), { signal });
}

type SessionStorage = Parameters<typeof clearCat21Session>[1];

/**
 * The session-authenticated bid POST to the orderbook. The SIGHASH_ALL sigs
 * commit the funds (the backend verifies them cryptographically), and a
 * session token proves control of the buyer's ordinals address so the bid can
 * only be filed under an address this wallet owns. Translates the wallet's
 * coarse network label to the bid DTO's enum via `toBidNetwork`
 * (mainnet⇒mainnet, regtest⇒regtest, any other⇒testnet3), so a regtest bid
 * matches a BACKEND_NETWORK=regtest backend. Throws on rejection so the
 * service's try/catch maps it to a typed 'broadcast-failed' denial.
 *
 * `signBip322` signs the session message with the ordinals key; `storage`
 * caches the token per address (the popup's localStorage, or the service
 * worker's memory).
 *
 * `beforePosting` runs once the session is signed and holds by the orderbook's clock, right
 * before the bid leaves; when it rejects, the bid stays here. `assertMayPostAgain` is asked
 * before the one retry after a refused sign-in; when it rejects, there is none, and the
 * outcome counts as open. A post that fails after `beforePosting` rejects with a
 * `BidPostError`, which says whether the bid may be posted, also by an earlier try of the
 * same signed bid (`tries`).
 */
export function postBidWithSession(session: {
  /** `openOutcome` as in `SignedSoFar`; the bid itself is signed already. */
  signBip322(message: string, openOutcome: string | null): Promise<string>;
  storage?: SessionStorage;
  beforePosting(bid: PostBidArgs): Promise<void>;
  /** Null for a bid the person confirmed. */
  assertMayPostAgain: (() => Promise<void>) | null;
  tries: BidTries;
}): Cat21RpcDeps['postBid'] {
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
    const { network } = request;
    const owner = { address: postArgs.buyerOrdinalsAddress, network };
    function signBip322(message: string) {
      const openOutcome = session.tries.open > 0 ? EARLIER_BID_MAY_BE_POSTED : null;
      return session.signBip322(message, openOutcome);
    }
    function signIn() {
      return getOrCreateCat21Session({ ...owner, signBip322, storage: session.storage });
    }
    const attempt = createBidAttempt(session.tries);
    let headers = await attempt.prepare(async () => {
      let signedIn = await signIn();
      const now = await readOrderbookClock(network);
      if (now !== null && !holdsAt(signedIn, now)) {
        clearCat21Session(owner, session.storage);
        signedIn = await signIn();
        if (!holdsAt(signedIn, now)) throw new Error(CLOCK_IS_WRONG);
      }
      await session.beforePosting(postArgs);
      return signedIn;
    });
    function post() {
      return attempt.send(() => postBidToCat21Orderbook({ request, headers, network }));
    }
    try {
      await post();
    } catch (err) {
      if (!(err instanceof BidPostError) || !isSignInRefusal(err.code)) throw err;
      // A cached token the backend rejects (expired, rotated): clear it, sign
      // a fresh one once, retry. Same recovery the ask flow uses.
      clearCat21Session(owner, session.storage);
      try {
        headers = await signIn();
      } catch {
        throw err;
      }
      try {
        await session.assertMayPostAgain?.();
      } catch (refusal) {
        throw attempt.endAfterSignInRefusal(refusal);
      }
      await post();
    }
  };
}

type PostBidArgs = Parameters<Cat21RpcDeps['postBid']>[0];

/** Whether the orderbook, whose clock says `nowMs`, takes the session. */
function holdsAt(headers: Cat21SessionHeaders, nowMs: number): boolean {
  return checkSessionValidity(headers['X-Cat21-Session-Valid-Until'], nowMs) === null;
}

/**
 * The time at the orderbook the bid goes to, from the `Date` of an answer to a read that names
 * neither a coin nor an address. Null when it is not known: the orderbook then decides on the
 * session. No cache answers, since a stored `Date` is an old one.
 */
async function readOrderbookClock(network: BitcoinNetwork): Promise<number | null> {
  try {
    const { headers } = await readOrderbook(network, asksPagePath(1, 1), { cache: 'no-store' });
    const date = Date.parse(headers.get('Date') ?? '');
    return Number.isNaN(date) ? null : date;
  } catch {
    return null;
  }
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
 * The session-authenticated ask POST to the orderbook, the one pipeline the
 * sell form and `cat21_create_ask` share:
 *
 *   1. `resolving`: the headline cat number and the live bundle on the
 *      seller's coin from cat21-ord (`resolveAskBundle`).
 *   2. `signing-session`: a session token for the ordinals address, signed
 *      with BIP-322 over the wallet's own fixed message (cached per orderbook
 *      and address).
 *   3. `posting`: the POST; a session the orderbook rejects is cleared, signed
 *      afresh and the POST retried once.
 *
 * `assertMayPost` is asked right before each POST; when it rejects, that one stays here.
 * Its refusal is the answer unless the first POST left open whether the ask is published.
 *
 * Resolves the headline cat number; rejects with the orderbook's error code (and
 * detail) when the ask is not published. `onStep` reports each step.
 */
export function askPublisher(session: {
  /** cat21-ord, for the headline number and the live bundle (`getCat21OrdApiClient()`). */
  ord: Parameters<typeof resolveAskBundle>[0];
  signBip322(message: string, action: SignedSoFar): Promise<string>;
  storage?: SessionStorage;
  assertMayPost(openOutcome: string | null): Promise<void>;
  onStep?(step: AskPublishStep): void;
}) {
  function step(name: AskPublishStep) {
    session.onStep?.(name);
  }
  function signIn(owner: SessionOwner, action: SignedSoFar) {
    return getOrCreateCat21Session({
      ...owner,
      signBip322: message => session.signBip322(message, action),
      storage: session.storage,
    });
  }
  return async function publishAsk(ask: AskToPublish): Promise<{ catNumber: number }> {
    // Before anything is read: on a network without an orderbook that is the answer.
    requireServerFor('orderbook', ask.network);
    step('resolving');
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
    const { network } = ask;
    const owner = { address: request.ordinalsAddress, network };
    step('signing-session');
    let headers = await signIn(owner, { isSignedAlready: false, openOutcome: null });
    step('posting');
    await session.assertMayPost(null);
    let result = await publishCat21Ask({ request, headers, network });
    let mayBePublished = !result.ok && result.mayBePublished;
    if (!result.ok && result.error.code === 'session-rejected') {
      const { error } = result;
      const openOutcome = mayBePublished ? ASK_IS_OPEN : null;
      clearCat21Session(owner, session.storage);
      step('signing-session');
      try {
        headers = await signIn(owner, { isSignedAlready: true, openOutcome });
        step('posting');
        await session.assertMayPost(openOutcome);
      } catch (refusal) {
        throw mayBePublished ? new Cat21AskPublishError(error, { mayBePublished }) : refusal;
      }
      result = await publishCat21Ask({ request, headers, network });
      if (!result.ok) mayBePublished ||= result.mayBePublished;
    }
    if (!result.ok) {
      throw new Cat21AskPublishError(result.error, { mayBePublished });
    }
    return { catNumber: request.catNumber };
  };
}

/**
 * The service's `publishAsk` port over `askPublisher`: the coarse
 * network label of the account context becomes the ask's network tag.
 */
export function publishAskWithSession(session: {
  ord: Parameters<typeof resolveAskBundle>[0];
  signBip322(message: string, action: SignedSoFar): Promise<string>;
  storage?: SessionStorage;
  assertMayPost(openOutcome: string | null): Promise<void>;
}): Cat21RpcDeps['publishAsk'] {
  const publish = askPublisher(session);
  return async args => {
    await publish({ ...args, network: toBidNetwork(args.network) });
  };
}

/**
 * One public read of the orderbook of `network`; an answer other than 2xx rejects with its
 * status. A network without an orderbook, and a wallet on no known network, reject
 * and ask nobody.
 */
async function readOrderbook(
  network: BitcoinNetwork | null,
  path: string,
  init?: Pick<RequestInit, 'cache'>
): Promise<Response> {
  if (network === null) throw new Error('The wallet is on no known network.');
  const orderbook = requireServerFor('orderbook', network);
  // An orderbook that never answers would hold slots of the read tools' shared
  // request gate and stall the cat21-ord reads waiting behind them.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ORDERBOOK_READ_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${orderbook}${path}`, {
      ...init,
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
  return response;
}

function asksPagePath(itemsPerPage: number, page: number): string {
  return `/api/v1/asks/${itemsPerPage}/${page}`;
}

/**
 * The orderbook's public reads the agent's `orderbook_asks` and `orderbook_bids`
 * tools need, as raw JSON for `make-read-only-probe-wires.ts` to validate
 * (it keeps structured, checked fields only, never free text). A non-2xx
 * answer rejects with its status. `readNetwork` names the network the wallet is on,
 * read for each request.
 */
export function orderbookReads(readNetwork: () => Promise<BitcoinNetwork | null>) {
  async function getJson(path: string): Promise<unknown> {
    const response = await readOrderbook(await readNetwork(), path);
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
      return getJson(asksPagePath(itemsPerPage, page));
    },
    /** `GET /api/v1/bids/outpoint/:catTxid/:catVout`, every open bid on one cat coin. */
    bidsOnOutpoint(txid: string, vout: number): Promise<unknown> {
      return getJson(`/api/v1/bids/outpoint/${txid}/${vout}`);
    },
  };
}
