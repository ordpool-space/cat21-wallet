import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';

import type { DeclaredCat21Intent } from './declared-cat21-intent';

/**
 * The cat UTXO the declared action moves or bids, as `<txid>:<vout>`, or
 * null when it involves none or the cat cannot be resolved. A transfer moves
 * the person's cat, a buy the seller's cat, an ask offers the person's cat
 * (all three resolved from cat21-ord like the execute does), an accept moves
 * the seller UTXO the bid names. A mint involves no cat UTXO; an autonomous
 * intent auto-confirms without the dialog and the execute runs the same
 * check, so it gets none. A cat that cannot be resolved is refused by the
 * execute with its own reason (`cat-utxo-resolve-failed`).
 */
export function catUnitOutpoint(
  declared: DeclaredCat21Intent | null,
  deps: Pick<Cat21RpcDeps, 'resolveCatUtxo'>
): string | null {
  if (declared == null || declared.intent.mode === 'autonomous') return null;
  if (declared.kind === 'accept_bid') {
    const { txid, vout } = declared.intent.expectedSellerUtxo;
    return `${txid}:${vout}`;
  }
  if (
    declared.kind !== 'transfer' &&
    declared.kind !== 'place_bid' &&
    declared.kind !== 'create_ask'
  ) {
    return null;
  }
  try {
    const cat = deps.resolveCatUtxo(declared.intent.catId);
    return `${cat.txid}:${cat.vout}`;
  } catch {
    return null;
  }
}
