/**
 * The IO halves of `Cat21RpcDeps` that the popup's deps (`useCat21RpcDeps`)
 * and the background's agent calls (`runAutonomousCat21Call`) share, so a
 * person and an agent read the same indexes and post bids the same way.
 */
import {
  type CatUtxoContentPort,
  type UtxoClassification,
  inspectCatUtxoViaOrd,
  classifyOutpoint as sdkClassifyOutpoint,
} from 'ordpool-sdk/core';

import { getCat21OrdBasePath, getOrdpoolOrdBasePath } from '@leather.io/services';

import { buildCreateListingRequest } from '@app/common/cat21-bazaar/build-create-listing-request';
import {
  postBidToCat21Bazaar,
  publishCat21Listing,
} from '@app/common/cat21-bazaar/cat21-bazaar-client';
import {
  CAT21_BAZAAR_BASE_URL,
  type Cat21BazaarPublishState,
  Cat21ListingPublishError,
} from '@app/common/cat21-bazaar/cat21-bazaar.types';
import { clearCat21Session, getOrCreateCat21Session } from '@app/common/cat21-bazaar/cat21-session';
import {
  classifyOutpointVerdict,
  toBidNetwork,
} from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import { resolveListingBundle } from '@app/pages/cat21-create-offer/publish-to-bazaar.helper';

import type { Cat21RpcDeps } from './cat21-rpc.service';

/**
 * The two content reads, from full ord (inscriptions, runes, rare sats) and
 * cat21-ord (cats):
 *   - `classifyOutpoint`: the four-class funding-safety scan, the last line of
 *     defence in autonomous mode (no confirmation dialog). A non-2xx from
 *     either index REJECTS, so the core never auto-picks the coin; the
 *     clean/has-assets/reject-on-unindexed decision is
 *     `classifyOutpointVerdict`. Never catch-and-return-clean.
 *   - `catUtxoContent`: what sits on a cat UTXO (every cat and ord inscription
 *     with its satpoint, and the runes). The SDK refuses to move a coin with
 *     anything on another sat than the cat; a failed read rejects and is
 *     refused as unknown content, never read as "only the cat".
 */
export function ordContentPorts(): Pick<Cat21RpcDeps, 'classifyOutpoint' | 'catUtxoContent'> {
  function indexes() {
    return { ordApiUrl: getOrdpoolOrdBasePath(), cat21OrdApiUrl: getCat21OrdBasePath() };
  }
  const catUtxoContent: CatUtxoContentPort = {
    inspectCatUtxo: (outpoint: string) => inspectCatUtxoViaOrd(outpoint, indexes()),
  };
  return {
    classifyOutpoint: async (outpoint: string): Promise<UtxoClassification> =>
      classifyOutpointVerdict(outpoint, await sdkClassifyOutpoint(outpoint, indexes())),
    catUtxoContent,
  };
}

type SessionStorage = Parameters<typeof clearCat21Session>[1];

/**
 * The session-authenticated bid POST to the Bazaar. The SIGHASH_ALL sigs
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
 */
export function postBidWithSession(session: {
  signBip322(message: string): Promise<string>;
  storage?: SessionStorage;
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
    const address = postArgs.buyerOrdinalsAddress;
    function signBip322(message: string) {
      return session.signBip322(message);
    }
    let headers = await getOrCreateCat21Session({ address, signBip322, storage: session.storage });
    let result = await postBidToCat21Bazaar({ request, headers });
    // A cached token the backend rejects (expired, rotated): clear it, sign
    // a fresh one once, retry. Same recovery the listing flow uses.
    if (!result.ok && result.error.code === 'session-rejected') {
      clearCat21Session(address, session.storage);
      headers = await getOrCreateCat21Session({ address, signBip322, storage: session.storage });
      result = await postBidToCat21Bazaar({ request, headers });
    }
    if (!result.ok) {
      throw new Error(
        result.error.detail ? `${result.error.code}: ${result.error.detail}` : result.error.code
      );
    }
  };
}

/**
 * How long one Bazaar read may take. The MCP host gives a read tool call 60 s
 * (`MUTATION_TIMEOUT_MS`), and a `bazaar_bids` page makes its Bazaar reads in
 * waves of 4, so one slow read gives up well inside a call.
 */
const BAZAAR_READ_TIMEOUT_MS = 10_000;

/** The steps of a listing publish, for a screen that shows them. */
type ListingPublishStep = Extract<
  Cat21BazaarPublishState,
  { step: 'resolving' | 'signing-session' | 'posting' }
>['step'];

/** The listing a publish sends, as the service and the sell form name it. */
interface ListingToPublish {
  /** The listing's network tag, as the Bazaar validates it against its deployment. */
  network: 'mainnet' | 'testnet3' | 'testnet4' | 'signet' | 'regtest';
  catId: string;
  sellerUtxo: { txid: string; vout: number };
  priceSats: number;
  paymentAddress: string;
  /** The seller's ordinals address: the session identity and the cat's owner. */
  ordinalsAddress: string;
}

/**
 * The session-authenticated listing POST to the Bazaar, the one pipeline the
 * sell form and `cat21_create_offer` share:
 *
 *   1. `resolving`: the headline cat number and the live bundle on the
 *      seller's coin from cat21-ord (`resolveListingBundle`).
 *   2. `signing-session`: a session token for the ordinals address, signed
 *      with BIP-322 over the wallet's own fixed message (cached per address).
 *   3. `posting`: the POST; a session the Bazaar rejects is cleared, signed
 *      afresh and the POST retried once.
 *
 * Resolves the headline cat number; rejects with the Bazaar's error code (and
 * detail) when the listing is not published. `onStep` reports each step.
 */
export function listingPublisher(session: {
  /** cat21-ord, for the headline number and the live bundle (`getCat21OrdApiClient()`). */
  ord: Parameters<typeof resolveListingBundle>[0];
  signBip322(message: string): Promise<string>;
  storage?: SessionStorage;
  onStep?(step: ListingPublishStep): void;
}) {
  function step(name: ListingPublishStep) {
    session.onStep?.(name);
  }
  function signBip322(message: string) {
    return session.signBip322(message);
  }
  return async function publishListing(listing: ListingToPublish): Promise<{ catNumber: number }> {
    step('resolving');
    const { headlineNumber, bundleCatNumbers } = await resolveListingBundle(session.ord, {
      catId: listing.catId,
      sellerUtxo: listing.sellerUtxo,
    });
    const request = buildCreateListingRequest({
      catNumber: headlineNumber,
      bundleCatNumbers,
      askSats: listing.priceSats,
      paymentAddress: listing.paymentAddress,
      ordinalsAddress: listing.ordinalsAddress,
      catTxid: listing.sellerUtxo.txid,
      catVout: listing.sellerUtxo.vout,
      network: listing.network,
    });
    const address = request.ordinalsAddress;
    step('signing-session');
    let headers = await getOrCreateCat21Session({ address, signBip322, storage: session.storage });
    step('posting');
    let result = await publishCat21Listing({ request, headers });
    if (!result.ok && result.error.code === 'session-rejected') {
      clearCat21Session(address, session.storage);
      step('signing-session');
      headers = await getOrCreateCat21Session({ address, signBip322, storage: session.storage });
      step('posting');
      result = await publishCat21Listing({ request, headers });
    }
    if (!result.ok) {
      throw new Cat21ListingPublishError(result.error);
    }
    return { catNumber: request.catNumber };
  };
}

/**
 * The service's `publishListing` port over `listingPublisher`: the coarse
 * network label of the account context becomes the listing's network tag.
 */
export function publishListingWithSession(session: {
  ord: Parameters<typeof resolveListingBundle>[0];
  signBip322(message: string): Promise<string>;
  storage?: SessionStorage;
}): Cat21RpcDeps['publishListing'] {
  const publish = listingPublisher(session);
  return async args => {
    await publish({ ...args, network: toBidNetwork(args.network) });
  };
}

/**
 * The Bazaar's public reads the agent's `bazaar_listings` and `bazaar_bids`
 * tools need, as raw JSON for `make-read-only-probe-wires.ts` to validate
 * (it keeps structured, checked fields only, never free text). A non-2xx
 * answer rejects with its status.
 */
export function bazaarReads() {
  async function getJson(path: string): Promise<unknown> {
    // A Bazaar that never answers would hold slots of the read tools' shared
    // request gate and stall the cat21-ord reads waiting behind them.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), BAZAAR_READ_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${CAT21_BAZAAR_BASE_URL}${path}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
    } catch {
      throw new Error(
        controller.signal.aborted
          ? `The Bazaar did not answer within ${BAZAAR_READ_TIMEOUT_MS / 1000} s: try again later.`
          : 'The Bazaar could not be reached: try again later.'
      );
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw new Error(`The Bazaar answered HTTP ${response.status}: try again later.`);
    }
    // A fixed message: a parser error quotes the body, which is Bazaar text.
    try {
      return await response.json();
    } catch {
      throw new Error('The Bazaar sent an answer that is not JSON: try again later.');
    }
  }
  return {
    /** `GET /api/v1/listings/:itemsPerPage/:currentPage`, the open orderbook. */
    listingsPage(itemsPerPage: number, page: number): Promise<unknown> {
      return getJson(`/api/v1/listings/${itemsPerPage}/${page}`);
    },
    /** `GET /api/v1/bids/outpoint/:catTxid/:catVout`, every open bid on one cat coin. */
    bidsOnOutpoint(txid: string, vout: number): Promise<unknown> {
      return getJson(`/api/v1/bids/outpoint/${txid}/${vout}`);
    },
  };
}
