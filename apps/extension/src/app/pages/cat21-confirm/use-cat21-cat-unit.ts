import { useQuery } from '@tanstack/react-query';

import { useReadAgainWhileHeld } from '@app/common/hooks/use-read-again-while-held';
import {
  type CatUnitState,
  type ConsentOutlook,
  type TradeNames,
  catUnitReadsAgain,
  readCatUnit,
  readConfirmableCatUnit,
} from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';

import { catUnitOutpoint } from './cat-unit-outpoint';
import type { DeclaredCat21Intent } from './declared-cat21-intent';

/** What the SDK calls the action a cat's coin is read for. */
function coinReadAction(kind: DeclaredCat21Intent['kind'] | undefined) {
  switch (kind) {
    case 'accept_bid':
      return 'accept';
    case 'create_ask':
      return 'ask';
    case 'place_bid':
      return 'create-bid';
    default:
      return 'transfer';
  }
}

/** The confirmation of what leaves with the coin, as far as the dialog knows it. */
interface CoinConsent {
  outlookOf(catUnit: CatUnitState): ConsentOutlook;
  /** Reads what the confirmation is asked for again, once the coin was. */
  readAgain(): Promise<unknown>;
}

/**
 * What sits on the cat UTXO the dialog's action moves, read before Approve
 * (`readCatUnit`): the assets that move with the cat, or the SDK's refusal.
 * A bid is checked under ord's offer rule against `tradeNames`
 * (`tradeNamesFor`), a transfer under the transfer rule.
 */
export function useCat21CatUnit(
  declared: DeclaredCat21Intent | null,
  deps: Pick<Cat21RpcDeps, 'resolveCatUtxo' | 'catUtxoContent'>,
  /**
   * Whether the cat-metadata query behind `deps.resolveCatUtxo` is still
   * loading: until it lands a transfer, a bid or an ask cannot name its cat UTXO.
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
  consent: CoinConsent
): CatUnitState {
  const waitsForCat =
    catLoading &&
    (declared?.kind === 'transfer' ||
      declared?.kind === 'place_bid' ||
      declared?.kind === 'create_ask');
  const outpoint = waitsForCat ? null : catUnitOutpoint(declared, deps);
  // Two cats can sit on one coin, so the coin alone does not say which one moves.
  const transferOf = declared?.kind === 'transfer' ? declared.intent.catId : null;
  const query = useQuery({
    queryKey: [
      'cat21-cat-unit',
      outpoint,
      deps.catUtxoContent,
      tradeNames,
      confirmable,
      declared?.kind,
      transferOf,
    ],
    enabled: outpoint != null,
    // Read fresh for every dialog: a coin's content can change between two
    // dialogs, and Approve must never stand on an earlier read.
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: () => {
      if (outpoint == null) return Promise.resolve<CatUnitState>({ status: 'not-applicable' });
      if (confirmable && transferOf !== null) {
        return readConfirmableCatUnit(deps.catUtxoContent, outpoint, { transferOf });
      }
      if (confirmable && declared?.kind === 'accept_bid' && tradeNames?.source === 'request') {
        return readConfirmableCatUnit(deps.catUtxoContent, outpoint, { names: tradeNames.names });
      }
      return readCatUnit(
        deps.catUtxoContent,
        outpoint,
        coinReadAction(declared?.kind),
        tradeNames ?? undefined
      );
    },
  });

  function currentState(): CatUnitState {
    if (waitsForCat && declared?.intent.mode !== 'autonomous') return { status: 'loading' };
    if (outpoint == null) return { status: 'not-applicable' };
    // Until the read is in, Approve waits (`catUnitHoldsApprove`).
    return query.data ?? { status: 'loading' };
  }
  const state = currentState();
  // The coin first: while it is unread the repeats go on. Once it is read they end,
  // so when only the second read fails, what is asked stays unknown and Approve held.
  useReadAgainWhileHeld(catUnitReadsAgain(state, consent.outlookOf(state)), async () => {
    await query.refetch({ cancelRefetch: false });
    await consent.readAgain();
  });
  return state;
}
