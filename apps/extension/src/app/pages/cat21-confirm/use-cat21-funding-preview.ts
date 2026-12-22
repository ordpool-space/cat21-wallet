import { useQuery } from '@tanstack/react-query';
import type { CoreFundingUtxo, FundingPinContent } from 'ordpool-sdk/core';

import { secondsInMs } from '@leather.io/utils';

import {
  type FundingPreviewState,
  outpointOf,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';
import type { Cat21Intent } from '@background/cat21/types';

import { fundingPreviewApplies, simulateFundingPreview } from './simulate-funding-preview';

/** How often the coins are read again while none can pay, as often as the balance is. */
export const COINS_READ_AGAIN_MS = secondsInMs(30);

/** Whether the preview failed because the coin set could not be read (`readFreshUtxos`). */
function isCoinsNotRead(error: Error | null): boolean {
  return error?.message.includes('funding-read-failed') ?? false;
}

/** Whether the preview asks to confirm a coin whose content could not be checked. */
function asksAboutUncheckedContent(preview: FundingPreviewState): boolean {
  if (!('picker' in preview)) return false;
  const requests = [preview.assetConsentRequest, ...(preview.mintLanding?.requests ?? [])];
  return requests.some(request => request?.unchecked != null);
}

/**
 * Whether another read of the coins can release Approve without the person: a
 * coin arrives in a wallet where nothing covers the action, the index reads a
 * coin it has not caught up to, or a failed read succeeds. A confirmation asked
 * for because a coin could not be checked is such a failed read too.
 */
function newReadMayRelease(preview: FundingPreviewState | undefined, failed: boolean): boolean {
  if (failed) return true;
  if (preview == null) return false;
  return (
    preview.status === 'insufficient' ||
    preview.status === 'error' ||
    (preview.status === 'expert-required' && preview.cause === 'unknown-content') ||
    asksAboutUncheckedContent(preview)
  );
}

/**
 * Funding preview for the manual confirm dialog (mint, transfer, buy) via the
 * SDK's `simulate*` (content-checked selection + fee, no signing), same inputs
 * as the execute so the notice matches Approve. Returns a `FundingPreviewState`
 * for `describeFundingNotice` / `isApproveBlocked`. create-ask, accept-bid
 * and autonomous intents are `not-applicable`.
 */
/**
 * How the dialog's reads of coins go on: again and again while one may free the
 * button (`repeat`), only when something about the request changes while
 * another reason holds it (`once`), or not at all (`off`), after a transaction
 * that may be out.
 */
export type CoinReads = 'repeat' | 'once' | 'off';

export function useCat21FundingPreview(
  intent: Cat21Intent | undefined,
  deps: Cat21RpcDeps,
  /**
   * Whether the funding UTXO query is still loading. Must gate the preview:
   * while loading `deps.spendableUtxos` returns [], and simulate reads that as
   * `insufficient` and caches it (the query key ignores utxo data).
   */
  fundingLoading: boolean,
  /**
   * Whether the cat-metadata query behind `deps.resolveCatUtxo` is still
   * loading. Transfer and buy resolve their cat inside the preview, and
   * `resolveCatUtxo` fails until that data lands, which would cache
   * `not-applicable` for a cat that is merely still loading, so the notice for
   * an asset coin would never appear. False for mint (no cat).
   */
  catLoading: boolean,
  /** The coin the person picked in the coin picker, or null for the SDK's own choice. */
  selection: (CoreFundingUtxo & FundingPinContent) | null,
  /**
   * The spendable coin set as a key (`fundingSetKey`): the preview re-runs
   * whenever the set changes, so it never shows a coin the set no longer has.
   */
  fundingSetKey: string,
  /** The dialog's fresh read of the coin set failed, so the set may be stale. */
  fundingReadFailed: boolean,
  /** Whether a coin that cannot pay now is read again. */
  reads: CoinReads
): FundingPreviewState {
  const applies = fundingPreviewApplies(intent);
  const query = useQuery({
    // Key varies on the intent; deps' ports are stable memoised. The enabled
    // gate holds the query until funding and the cat have loaded.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryKey: [
      'cat21-funding-preview',
      intent,
      selection ? outpointOf(selection) : null,
      fundingSetKey,
    ],
    enabled: applies && reads !== 'off' && !fundingLoading && !catLoading,
    // Each run reads the coin set from the network; a window focus is no
    // reason to read it again.
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) =>
      reads === 'repeat' &&
      newReadMayRelease(state.data, fundingReadFailed || state.status === 'error')
        ? COINS_READ_AGAIN_MS
        : false,
    queryFn: (): Promise<FundingPreviewState> =>
      intent
        ? simulateFundingPreview(intent, deps, selection)
        : Promise.resolve({ status: 'not-applicable' }),
  });

  if (!applies) return { status: 'not-applicable' };
  // A failed try counts at once, while the query still tries again: an earlier
  // "nothing covers" is no longer known to be true.
  if (fundingReadFailed || isCoinsNotRead(query.error) || isCoinsNotRead(query.failureReason)) {
    return { status: 'coins-not-read', readsAgain: reads === 'repeat' };
  }
  if (fundingLoading || catLoading) return { status: 'loading' };
  if (query.isError) return { status: 'error' };
  if (query.data) return query.data;
  return { status: 'loading' };
}
