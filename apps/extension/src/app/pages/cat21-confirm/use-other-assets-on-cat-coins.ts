import { useQuery } from '@tanstack/react-query';
import { classificationAssets, namesAssets } from 'ordpool-sdk/core';

import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';

/**
 * Whether one of the cat coins kept back at the payment address carries more
 * than cats: an inscription, a rune or a rare sat. The cat check of the wallet's
 * coins names cats alone, and the funding scan reads only coins that cover the
 * action, so a small cat coin is read here. One coin after the other, up to the
 * first that carries more, and once per set of coins: what sits on an outpoint
 * does not change. False until that is read, and when it cannot be read.
 */
export function useOtherAssetsOnCatCoins(
  outpoints: readonly string[],
  deps: Pick<Cat21RpcDeps, 'classifyOutpoint'>,
  /** Whether the kept-back sats are told at all. */
  enabled: boolean
): boolean {
  const query = useQuery({
    // `cat21-ord-` keeps the outpoints out of the stored query cache (`persistence.ts`).
    queryKey: ['cat21-ord-other-assets-on-cat-coins', [...outpoints].sort()],
    enabled: enabled && outpoints.length > 0,
    staleTime: Infinity,
    // Not read over by itself: a read our time limit ended would end so again.
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async () => {
      for (const outpoint of outpoints) {
        const assets = classificationAssets(await deps.classifyOutpoint(outpoint));
        // What was found counts, whether or not the rest of the coin was read.
        if (assets && namesAssets({ ...assets, catIds: [], incomplete: false })) return true;
      }
      return false;
    },
  });
  return query.data ?? false;
}
