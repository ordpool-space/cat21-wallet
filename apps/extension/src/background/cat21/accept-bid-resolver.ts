/**
 * `cat21_accept_bid({ catId, bidSats, expectedCatIds, expectedInscriptionIds, bidId?, mode? })`:
 * an agent accepts an open orderbook bid on one of its cats by naming the cat,
 * the amount and everything on the cat's coin. The wallet
 * finds the bid itself and turns the call into the pasted-form accept intent
 * it already validates, so the accept runs unchanged:
 *
 *   - `expectedCatId` is the agent's cat (its mint txid), `expectedPriceSats`
 *     its `bidSats`;
 *   - `expectedCatIds` and `expectedInscriptionIds` are passed on as the agent
 *     named them: every cat (by mint txid) and every ord inscription on the
 *     coin, together ord's repeatable `--inscription`; the SDK gate checks
 *     their shape and the accept checks them against the coin;
 *   - `expectedSellerUtxo` is where cat21-ord has the cat now (read uncached),
 *     never a coin the orderbook names;
 *   - `bidPsbt` is the buyer's half-signed PSBT of the matching bid: on the
 *     wallet's network, on that coin, for exactly `bidSats`; the one `bidId`
 *     names (from `orderbook_bids`), or the earliest when several buyers bid the
 *     same and none is named.
 *
 * The accept then proves the rest against the PSBT (input 0 is that coin, the
 * price reaches the account's own payment address, the buyer pays the fee) and
 * signs only the cat input. Nothing here signs or spends.
 */
import { type CatId, isCatId, parseCatId } from 'ordpool-sdk/core';

import { NoServerError } from '@leather.io/models';

import { fetchCatById } from '@shared/cat21/cat21-ord-cats';

import type { Cat21AcceptBidIntent, Cat21RpcResult } from './types';

/** A bid id as the orderbook assigns it: a UUID v4, as `orderbook_bids` checks it. */
const BID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** Bitcoin's 21 million BTC in sats; no amount is larger. */
const MAX_MONEY_SATS = 2_100_000_000_000_000;

export interface AcceptBidPorts {
  /** The wallet's Bitcoin network as the orderbook's `network` field names it. */
  walletNetwork(): Promise<string>;
  /** Where cat21-ord has the cat now: its satpoint `<txid>:<vout>:<offset>`. */
  catSatpoint(catId: CatId): Promise<string>;
  /** The orderbook's open bids on one coin, raw JSON. */
  bidsOnOutpoint(txid: string, vout: number): Promise<unknown>;
}

/**
 * How long the cat21-ord read of a `cat21_accept_bid` may take, as long as an
 * orderbook read (`cat21-deps-io.ts`): it runs in the autonomous queue, so a read that never answers
 * must not hold the calls behind it.
 */
const CAT21_ORD_READ_TIMEOUT_MS = 10_000;

/** Where cat21-ord has the cat now, for `cat21_accept_bid`; the agent reads why it is not known. */
export async function readCatSatpoint(
  client: Parameters<typeof fetchCatById>[0],
  catId: CatId
): Promise<string> {
  try {
    const cat = await fetchCatById(client, catId, {
      skipCache: true,
      signal: AbortSignal.timeout(CAT21_ORD_READ_TIMEOUT_MS),
    });
    return cat.satpoint;
  } catch (err) {
    // The network has no cat21-ord, so another id or another try changes nothing.
    if (err instanceof NoServerError) throw err;
    throw new Error(
      `cat21-ord did not answer for ${catId} in time or does not know it: take the id from list_cats and try again`
    );
  }
}

type AcceptBidResolution =
  | { ok: true; intent: Cat21AcceptBidIntent }
  | { ok: false; result: Cat21RpcResult };

function refused(detail: string): AcceptBidResolution {
  return { ok: false, result: { ok: false, value: { reason: 'intent-shape-invalid', detail } } };
}

/** A bid's creation time for ordering; one the orderbook did not send sorts last. */
function createdAtOf(value: unknown): number {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `<txid>:<vout>:<offset>` with a 64-hex txid and whole numbers, or null. */
function outpointOf(satpoint: string): { txid: string; vout: number } | null {
  const match = /^([0-9a-f]{64}):(\d{1,10}):(\d{1,20})$/u.exec(satpoint);
  if (!match) return null;
  return { txid: match[1], vout: Number(match[2]) };
}

export async function resolveAcceptBid(
  payload: unknown,
  ports: AcceptBidPorts
): Promise<AcceptBidResolution> {
  if (!isRecord(payload)) {
    return refused(
      'cat21_accept_bid takes { catId, bidSats, expectedCatIds, expectedInscriptionIds, bidId?, mode? }'
    );
  }
  const { bidSats, expectedCatIds, expectedInscriptionIds, bidId, mode } = payload;
  if (!isCatId(payload.catId)) {
    return refused(
      'catId is the cat id, its mint txid (64 hex characters): take it from list_cats or orderbook_bids'
    );
  }
  const catId = parseCatId(payload.catId);
  if (
    typeof bidSats !== 'number' ||
    !Number.isSafeInteger(bidSats) ||
    bidSats <= 0 ||
    bidSats > MAX_MONEY_SATS
  ) {
    return refused('bidSats is the bid in whole sats: take it from orderbook_bids');
  }
  if (
    !Array.isArray(expectedCatIds) ||
    !expectedCatIds.every((id): id is string => typeof id === 'string')
  ) {
    return refused(
      'expectedCatIds names every cat on the coin by its cat id: the cats sharing its outpoint in list_cats, and any cat a cat-utxo-refused answer names'
    );
  }
  if (
    !Array.isArray(expectedInscriptionIds) ||
    !expectedInscriptionIds.every((id): id is string => typeof id === 'string')
  ) {
    return refused(
      'expectedInscriptionIds names every ord inscription on the coin, empty when it carries none: any inscription a cat-utxo-refused answer names'
    );
  }
  if (bidId !== undefined && (typeof bidId !== 'string' || !BID_ID.test(bidId))) {
    return refused('bidId is the bid id from orderbook_bids, or left out');
  }
  if (mode !== undefined && mode !== 'manual' && mode !== 'autonomous') {
    return refused("mode is 'manual' or 'autonomous'");
  }

  const network = await ports.walletNetwork();
  const coin = outpointOf(await ports.catSatpoint(catId));
  if (!coin) return refused(`cat21-ord answered no coin for ${catId}`);
  const bids = await ports.bidsOnOutpoint(coin.txid, coin.vout);
  if (!Array.isArray(bids)) {
    return refused('The orderbook sent an answer of another shape: try again later.');
  }

  const matching = bids
    .flatMap(bid =>
      isRecord(bid) &&
      typeof bid.id === 'string' &&
      BID_ID.test(bid.id) &&
      (bidId === undefined || bid.id === bidId) &&
      bid.network === network &&
      bid.catTxid === coin.txid &&
      bid.catVout === coin.vout &&
      bid.bidSats === bidSats &&
      typeof bid.psbtBase64 === 'string' &&
      bid.psbtBase64.length > 0
        ? [{ psbtBase64: bid.psbtBase64, createdAt: createdAtOf(bid.createdAt) }]
        : []
    )
    .sort((a, b) => a.createdAt - b.createdAt);
  const [earliest] = matching;
  if (!earliest) {
    return refused(
      bidId === undefined
        ? `no open bid of ${bidSats} sats on ${catId}: call orderbook_bids for the open bids`
        : `no open bid ${bidId} of ${bidSats} sats on ${catId}: call orderbook_bids for the open bids`
    );
  }

  return {
    ok: true,
    intent: {
      bidPsbt: earliest.psbtBase64,
      expectedCatId: catId,
      expectedPriceSats: bidSats,
      expectedSellerUtxo: coin,
      expectedCatIds,
      expectedInscriptionIds,
      ...(mode === undefined ? {} : { mode }),
    },
  };
}
