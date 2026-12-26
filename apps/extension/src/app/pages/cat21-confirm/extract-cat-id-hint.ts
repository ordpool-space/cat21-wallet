import { type CatId, isCatId, parseCatId } from 'ordpool-sdk/core';

import type { Cat21Intent } from '@background/cat21/types';

/**
 * Pulls the cat id out of a `Cat21Intent` for the deps' cat21-ord
 * pre-fetch (`useCat21RpcDeps`'s `catIdHint`). The three intent
 * shapes that carry one each spell it differently:
 *
 *   - `Cat21TransferIntent` / `Cat21CreateAskIntent` / `Cat21PlaceBidIntent` → `catId`
 *   - `Cat21AcceptBidIntent`                        → `expectedCatId`
 *   - `Cat21MintIntent`                               → none (returns undefined)
 *
 * Returning `undefined` for mint, or for a value that is not a cat id, is
 * the contract `useCat21RpcDeps` relies on to skip the cat21-ord query
 * (no cat to look up means no fetch fires; the SDK gate refuses a
 * malformed id with its own reason).
 */
export function extractCatIdHint(intent: Cat21Intent | undefined): CatId | undefined {
  if (!intent) return undefined;
  let raw: string | undefined;
  if ('catId' in intent) raw = intent.catId;
  else if ('expectedCatId' in intent) raw = intent.expectedCatId;
  return isCatId(raw) ? parseCatId(raw) : undefined;
}
