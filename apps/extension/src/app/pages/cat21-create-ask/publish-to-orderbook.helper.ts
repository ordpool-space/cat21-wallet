/**
 * Pure logic behind the ask publish (`askPublisher`, used by
 * `usePublishToOrderbook` and `cat21_create_ask` over MCP), kept apart so the
 * shape-sensitive parts are unit-testable without a React/Redux/inversify
 * harness.
 *
 * The load-bearing piece is `resolveAskBundle`: it turns the cats on the
 * seller's coin (cat21-ord's `/output`, read as cat ids) into the cat NUMBERS
 * the orderbook DTO expects, each looked up by its cat id.
 */
import type { CatId } from 'ordpool-sdk/core';

import type { Cat21OrdApiClient } from '@leather.io/services';

import { fetchCatById, fetchCatIdsAtOutput } from '@shared/cat21/cat21-ord-cats';

import {
  Cat21AskPublishError,
  type Cat21OrderbookError,
} from '@app/common/cat21-orderbook/cat21-orderbook.types';

/** The two cat21-ord reads the bundle resolution needs. */
type BundleCatNumberResolver = Pick<Cat21OrdApiClient, 'fetchCat21' | 'fetchOutput'>;

type AskNetwork = 'mainnet' | 'testnet3' | 'testnet4' | 'signet' | 'regtest';

/**
 * Map the wallet's active bitcoin network mode to the ask's network tag,
 * which the backend validates against its deployment. Production is 'mainnet'
 * (ADR-7); the E2E chain-truth suite drives 'regtest' against a real regtest
 * orderbook backend. Any other mode collapses to 'testnet3'.
 */
export function toAskNetwork(mode: string): AskNetwork {
  if (mode === 'mainnet') return 'mainnet';
  if (mode === 'regtest') return 'regtest';
  return 'testnet3';
}

interface ResolvedAskBundle {
  headlineNumber: number;
  /** Every cat number on the UTXO, in the order cat21-ord listed the cats. */
  bundleCatNumbers: number[];
}

/**
 * Resolve the headline cat number and the full bundle-of-numbers riding on the
 * seller's UTXO.
 *
 * `fetchOutput` is called with `skipCache: true` on purpose: the bundle must be
 * the LIVE set at publish time, because the backend cross-checks it against
 * ord's live `/output` and rejects on `cats-bundle-drift`. The headline cat is
 * read once and reused when it appears in the bundle, saving a redundant
 * lookup for the common single-cat UTXO.
 */
export async function resolveAskBundle(
  ord: BundleCatNumberResolver,
  args: { catId: CatId; sellerUtxo: { txid: string; vout: number } }
): Promise<ResolvedAskBundle> {
  const headline = await fetchCatById(ord, args.catId);
  const outpoint = `${args.sellerUtxo.txid}:${args.sellerUtxo.vout}`;
  const catIds = await fetchCatIdsAtOutput(ord, outpoint, { skipCache: true });
  const bundleCatNumbers = await Promise.all(
    catIds.map(async catId =>
      catId === args.catId ? headline.number : (await fetchCatById(ord, catId)).number
    )
  );
  return { headlineNumber: headline.number, bundleCatNumbers };
}

/**
 * The error the sell form shows for a failed publish: the orderbook's own error
 * when it refused the ask, `maybe-posted` when its answer to the ask did not come,
 * otherwise (before the ask left) a network error carrying the message.
 */
export function publishFailureOf(err: unknown): Cat21OrderbookError {
  if (err instanceof Cat21AskPublishError) {
    const { orderbookError } = err;
    return orderbookError.code === 'network-error'
      ? { ...orderbookError, code: 'maybe-posted' }
      : orderbookError;
  }
  return { code: 'network-error', detail: err instanceof Error ? err.message : String(err) };
}
