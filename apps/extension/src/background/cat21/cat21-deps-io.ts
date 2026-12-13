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

import { postBidToCat21Bazaar } from '@app/common/cat21-bazaar/cat21-bazaar-client';
import { CAT21_BAZAAR_BASE_URL } from '@app/common/cat21-bazaar/cat21-bazaar.types';
import { clearCat21Session, getOrCreateCat21Session } from '@app/common/cat21-bazaar/cat21-session';
import {
  classifyOutpointVerdict,
  toBidNetwork,
} from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';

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
