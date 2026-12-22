import { useQuery } from '@tanstack/react-query';

import {
  type CatUnitState,
  type TradeNames,
  catContentUnknown,
  readCatUnit,
  readConfirmableCatUnit,
} from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import { contentReadEndedByLimit } from '@app/features/plain-send-coins/content-read-signal';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';

import { catUnitOutpoint } from './cat-unit-outpoint';
import type { DeclaredCat21Intent } from './declared-cat21-intent';
import { COINS_READ_AGAIN_MS, type CoinReads } from './use-cat21-funding-preview';

/**
 * What sits on the cat UTXO the dialog's action moves, read before Approve
 * (`readCatUnit`): the assets that move with the cat, or the SDK's refusal.
 * A bid is checked under ord's offer rule against `tradeNames`
 * (`tradeNamesFor`), a transfer under the transfer rule. A coin that could not
 * be checked is read again until it is, except where our own time limit ended
 * the read (`contentReadEndedByLimit`); a refusal for what is on it is final.
 */
export function useCat21CatUnit(
  declared: DeclaredCat21Intent | null,
  deps: Cat21RpcDeps,
  /**
   * Whether the cat-metadata query behind `deps.resolveCatUtxo` is still
   * loading: until it lands a transfer or buy cannot name its cat UTXO.
   */
  catLoading: boolean,
  /** The names a bid's coin is checked against; null for a transfer. */
  tradeNames: TradeNames | null,
  /**
   * Whether a person may confirm what leaves with the coin (a transfer or
   * the seller's accept in the popup's own dialog): the coin is then read
   * under the SDK's confirmable rule (`readConfirmableCatUnit`).
   */
  confirmable: boolean,
  /** Whether a coin that could not be checked is read again. */
  reads: CoinReads
): CatUnitState {
  const waitsForCat =
    catLoading && (declared?.kind === 'transfer' || declared?.kind === 'place_bid');
  const outpoint = waitsForCat ? null : catUnitOutpoint(declared, deps);
  const query = useQuery({
    queryKey: [
      'cat21-cat-unit',
      outpoint,
      deps.catUtxoContent,
      tradeNames,
      confirmable,
      declared?.kind,
    ],
    enabled: outpoint != null && reads !== 'off',
    // Read fresh for every dialog: a coin's content can change between two
    // dialogs, and Approve must never stand on an earlier read.
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) =>
      reads === 'repeat' &&
      !(outpoint != null && contentReadEndedByLimit(outpoint)) &&
      (state.status === 'error' || (state.data != null && catContentUnknown(state.data)))
        ? COINS_READ_AGAIN_MS
        : false,
    queryFn: () => {
      if (outpoint == null) return Promise.resolve<CatUnitState>({ status: 'not-applicable' });
      if (confirmable && declared?.kind === 'transfer') {
        return readConfirmableCatUnit(deps.catUtxoContent, outpoint, null);
      }
      if (confirmable && declared?.kind === 'accept_bid' && tradeNames?.source === 'request') {
        return readConfirmableCatUnit(deps.catUtxoContent, outpoint, tradeNames.names);
      }
      return readCatUnit(deps.catUtxoContent, outpoint, tradeNames ?? undefined);
    },
  });

  if (waitsForCat && declared?.intent.mode !== 'autonomous') return { status: 'loading' };
  if (outpoint == null) return { status: 'not-applicable' };
  // Until the read is in, Approve waits (`catUnitHoldsApprove`).
  return query.data ?? { status: 'loading' };
}
