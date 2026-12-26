import { useRef } from 'react';

import { useQuery } from '@tanstack/react-query';
import type { CoreFundingUtxo, FundingPinContent, UtxoClassification } from 'ordpool-sdk/core';

import { useKeptFailures } from '@app/common/hooks/use-kept-failures';
import { useReadAgainWhileHeld } from '@app/common/hooks/use-read-again-while-held';
import {
  type FundingPreviewState,
  isPreviewOpen,
  outpointOf,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { coinVerdict } from '@app/features/plain-send-coins/plain-send-coins.model';
import { endingInTime } from '@app/features/plain-send-coins/scan-time-limit';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';
import type { Cat21Intent } from '@background/cat21/types';

import {
  fundingPreviewApplies,
  previewedAccountKey,
  previewedCatKey,
  simulateFundingPreview,
} from './simulate-funding-preview';

/**
 * Funding preview for the manual confirm dialog (mint, transfer, buy) via the
 * SDK's `simulate*` (content-checked selection + fee, no signing), same inputs
 * as the execute so the notice matches Approve. Returns a `FundingPreviewState`
 * for `describeFundingNotice` / `isApproveBlocked`. create-ask, accept-bid
 * and autonomous intents are `not-applicable`. While it is open (`isPreviewOpen`)
 * it runs again by itself, without a new scan of a coin whose content is known.
 */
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
   * `resolveCatUtxo` fails until that data lands, so a run before it would show
   * a failure for a cat that is merely still loading. False for mint (no cat)
   * and once a read of the cat failed: Approve then waits on that failure.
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
  fundingReadFailed: boolean
): FundingPreviewState {
  const applies = fundingPreviewApplies(intent);
  const known = useRef(new Map<string, UtxoClassification>());
  const isRepeat = useRef(false);
  const failureOf = useKeptFailures();
  const query = useQuery({
    // A fee is shown only for the very preview it comes from: the intent with its
    // rate, the account and network, the picked coin, the cat's coin and the coin
    // set. deps' ports are stable memoised. The enabled
    // gate holds the query until funding and the cat have loaded.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryKey: [
      'cat21-funding-preview',
      intent,
      previewedAccountKey(deps),
      selection ? outpointOf(selection) : null,
      catLoading ? null : previewedCatKey(intent, deps),
      fundingSetKey,
    ],
    enabled: applies && !fundingLoading && !catLoading,
    // Each run reads the coin set from the network; a window focus is no
    // reason to read it again.
    refetchOnWindowFocus: false,
    // The coin checks end with this run's own signal. React Query drops a run
    // whose dialog is closed, so a check that was given up is never the answer
    // the next dialog shows.
    queryFn: ({ signal }): Promise<FundingPreviewState> => {
      if (!intent) return Promise.resolve({ status: 'not-applicable' });
      // Only a repeat keeps the scans before it: the first run, another coin and
      // "Check again" scan every coin. Each of them starts a list of its own, so
      // a run it took the place of adds nothing to it.
      if (!isRepeat.current) known.current = new Map();
      return simulateFundingPreview(
        intent,
        {
          ...deps,
          classifyOutpoint: scanningOnce(
            outpoint => deps.classifyOutpoint(outpoint, signal),
            known.current
          ),
          catUtxoContent: {
            inspectCatUtxo: outpoint => endingInTime(deps.catUtxoContent.inspectCatUtxo(outpoint)),
          },
        },
        selection
      );
    },
  });

  function currentState(): FundingPreviewState {
    if (!applies) return { status: 'not-applicable' };
    if (fundingReadFailed) return { status: 'error' };
    if (fundingLoading || catLoading) return { status: 'loading' };
    // A failed run stays shown while it runs again.
    if (failureOf('preview', query)) return { status: 'error' };
    if (query.data) return query.data;
    return { status: 'loading' };
  }
  const state = currentState();
  // A failed coin read is shown while the cat loads too, but a repeat then would
  // run without the cat.
  useReadAgainWhileHeld(isPreviewOpen(state) && !catLoading, async () => {
    // `refetch` starts its run before it returns, so the mark is on for that run
    // alone: "Check again" while it runs scans every coin.
    isRepeat.current = true;
    const run = query.refetch({ cancelRefetch: false });
    isRepeat.current = false;
    await run;
  });
  return state;
}

/**
 * The scan of a coin, without a second one for a coin whose content `known`
 * tells. A scan without an answer in time is a failed one, so no repeat waits
 * for it.
 */
function scanningOnce(
  classify: Cat21RpcDeps['classifyOutpoint'],
  known: Map<string, UtxoClassification>
): Cat21RpcDeps['classifyOutpoint'] {
  return async outpoint => {
    const answer = known.get(outpoint) ?? (await classify(outpoint));
    if (coinVerdict({ state: 'scanned', classification: answer }).kind !== 'unknown') {
      known.set(outpoint, answer);
    }
    return answer;
  };
}
