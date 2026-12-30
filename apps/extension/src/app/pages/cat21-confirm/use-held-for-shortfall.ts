import { useQuery } from '@tanstack/react-query';

import type { HeldAs } from '@shared/cat21/spent-outpoints';

import type { FundingPreviewState } from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';
import type { Cat21Intent } from '@background/cat21/types';

import { fundingSetKey } from './funding-set-key';
import { wouldPayWith } from './simulate-funding-preview';
import type { FreshFundingUtxos } from './use-fresh-funding-utxos';

/**
 * How the coins are held that an action lacks: null while it lacks nothing, when it would
 * lack bitcoin with them too, or while that is not known.
 */
export function useHeldForShortfall(
  intent: Cat21Intent | undefined,
  deps: Cat21RpcDeps,
  { held, heldCoins, setKey }: Pick<FreshFundingUtxos, 'held' | 'heldCoins' | 'setKey'>,
  { status }: FundingPreviewState
): HeldAs | null {
  const { data: wouldPay } = useQuery({
    // The preview's key, with the coins in use; the ports of `deps` are stable.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryKey: ['cat21-funding-held', intent, setKey, fundingSetKey(heldCoins)],
    enabled: status === 'insufficient' && held !== null,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: ({ signal }) =>
      intent
        ? wouldPayWith(heldCoins, intent, {
            ...deps,
            classifyOutpoint: outpoint => deps.classifyOutpoint(outpoint, signal),
          })
        : false,
  });
  return status === 'insufficient' && wouldPay ? held : null;
}
