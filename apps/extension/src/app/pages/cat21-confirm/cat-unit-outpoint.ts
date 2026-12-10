import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';

import type { DeclaredCat21Intent } from './declared-cat21-intent';

/**
 * The cat UTXO the declared action moves, as `<txid>:<vout>`, or null when it
 * moves none or the cat cannot be resolved. A transfer moves the person's cat,
 * a buy the seller's cat (both resolved from cat21-ord like the execute does),
 * an accept the seller UTXO the offer names. A mint and a listing move no cat
 * UTXO; an autonomous intent auto-confirms without the dialog and the execute
 * runs the same check, so it gets none. A cat that cannot be resolved is
 * refused by the execute with its own reason (`cat-utxo-resolve-failed`).
 */
export function catUnitOutpoint(
  declared: DeclaredCat21Intent | null,
  deps: Pick<Cat21RpcDeps, 'resolveCatUtxo'>
): string | null {
  if (declared == null || declared.intent.mode === 'autonomous') return null;
  if (declared.kind === 'accept_offer') {
    const { txid, vout } = declared.intent.expectedSellerUtxo;
    return `${txid}:${vout}`;
  }
  if (declared.kind !== 'transfer' && declared.kind !== 'buy') return null;
  try {
    const cat = deps.resolveCatUtxo(declared.intent.catId);
    return `${cat.txid}:${cat.vout}`;
  } catch {
    return null;
  }
}
