/**
 * Read + retract a cat's existing orderbook ask, from the sell form.
 *
 * The sell form deep-links with a `prefilledCatNumber`; before the user
 * re-lists, we show whether the cat is ALREADY listed (and for how
 * much) and offer a one-click Unlist. This closes the two obvious
 * trading gaps: double-ask confusion, and "how do I take it
 * down". Consumes `fetchCat21AskForCat` (public read, no auth)
 * and `unlistCat21` (session-authed DELETE).
 *
 * Uses the shared `useCat21SessionSigner` so the unlist DELETE reuses
 * the same cached 24 h session token as publishing, no extra
 * signature prompt when the seller already listed in this window.
 */
import { useCallback, useEffect, useState } from 'react';

import {
  fetchCat21AskForCat,
  unlistCat21,
} from '@app/common/cat21-orderbook/cat21-orderbook-client';
import {
  clearCat21Session,
  getOrCreateCat21Session,
} from '@app/common/cat21-orderbook/cat21-session';
import { mayHaveReachedOrderbook } from '@app/common/cat21-orderbook/unanswered-by-orderbook';
import { useCat21SessionSigner } from '@app/common/cat21-orderbook/use-cat21-session-signer';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

type Cat21AskView =
  | { step: 'idle' }
  | { step: 'loading' }
  /** No active ask for this cat. */
  | { step: 'none' }
  /** Cat is listed; catNumber carried for the unlist call. */
  | { step: 'listed'; catNumber: number; askSats: number }
  | { step: 'unlisting'; catNumber: number }
  | { step: 'unlisted' }
  /** The orderbook did not say whether the cat is listed. */
  | { step: 'unread' }
  /** `mayBeDown`: the request left the wallet and no answer of the orderbook came. */
  | { step: 'unlist-failed'; mayBeDown: boolean };

interface UseCat21AskResult {
  view: Cat21AskView;
  /** Look up the current ask for the cat with number `catNumber`. */
  refresh(catNumber: number | null): void;
  /** Retract the ask shown in the `listed` state. No-op otherwise. */
  unlist(): void;
}

function useCat21Ask(): UseCat21AskResult {
  const [view, setView] = useState<Cat21AskView>({ step: 'idle' });
  const { ordinalsAddress, signBip322 } = useCat21SessionSigner();
  const network = useCurrentNetwork().chain.bitcoin.bitcoinNetwork;

  const refresh = useCallback(
    (catNumber: number | null) => {
      if (catNumber === null) {
        setView({ step: 'idle' });
        return;
      }
      setView({ step: 'loading' });
      void (async () => {
        try {
          const res = await fetchCat21AskForCat({ catNumber, network });
          if (!res.ok) {
            setView({ step: 'unread' });
            return;
          }
          setView(
            res.value === null
              ? { step: 'none' }
              : { step: 'listed', catNumber, askSats: res.value.askSats }
          );
        } catch {
          setView({ step: 'unread' });
        }
      })();
    },
    [network]
  );

  const unlist = useCallback(() => {
    setView(prev => {
      if (prev.step !== 'listed') return prev;
      const { catNumber } = prev;
      const owner = { address: ordinalsAddress, network };
      void (async () => {
        try {
          let headers = await getOrCreateCat21Session({ ...owner, signBip322 });
          let res = await unlistCat21({ catNumber, headers, network });
          if (!res.ok && res.error.code === 'session-rejected') {
            clearCat21Session(owner);
            headers = await getOrCreateCat21Session({ ...owner, signBip322 });
            res = await unlistCat21({ catNumber, headers, network });
          }
          setView(
            res.ok
              ? { step: 'unlisted' }
              : {
                  step: 'unlist-failed',
                  mayBeDown: mayHaveReachedOrderbook(
                    `${res.error.code}: ${res.error.detail ?? ''}`
                  ),
                }
          );
        } catch {
          // Only the signature of the session throws, before a request leaves.
          setView({ step: 'unlist-failed', mayBeDown: false });
        }
      })();
      return { step: 'unlisting', catNumber };
    });
  }, [network, ordinalsAddress, signBip322]);

  return { view, refresh, unlist };
}

/** Auto-refresh helper: fire `refresh(catNumber)` whenever the number changes. */
export function useCat21AskFor(catNumber: number | null): UseCat21AskResult {
  const ask = useCat21Ask();
  const { refresh } = ask;
  useEffect(() => refresh(catNumber), [catNumber, refresh]);
  return ask;
}
