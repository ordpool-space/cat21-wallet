/**
 * Resolve a buy target from the discovery field on the Cat21 Buy page.
 *
 * Given a cat number (parsed from a bare number OR a shared ask link),
 * this fetches two things:
 *   - the cat's id (its mint txid) + current existence, from cat21-ord
 *     (`findCatByNumber`): the `catId` the SDK gate + buy builder need;
 *   - the cat's active orderbook ask (`fetchCat21AskForCat`):
 *     the ask price + seller payment address, when the cat is listed.
 *
 * The seller payment address comes from the ask link's `payTo` (when
 * the buyer pasted a link) OR the ask's `payTo` (by-number path),
 * NEVER from an on-chain owner lookup (payment-address-provenance
 * HARD RULE). If neither carries it, the target resolves `ready` with
 * `sellerPaymentAddress: null` and the page asks the buyer to paste a
 * full ask link.
 *
 * One lookup counts: the last one asked for. An answer to an earlier one, or
 * one that arrives after `reset`, is dropped.
 */
import { useCallback, useRef, useState } from 'react';

import { getCat21OrdApiClient } from '@leather.io/services';

import { findCatByNumber } from '@shared/cat21/cat21-ord-cats';

import { fetchCat21AskForCat } from '@app/common/cat21-orderbook/cat21-orderbook-client';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import type { ParsedBuyTarget } from './cat21-buy-form.helper';

type Cat21BuyTargetView =
  | { step: 'idle' }
  | { step: 'loading' }
  | {
      step: 'ready';
      /** The cat id (its mint txid) for the intent + gate. */
      catId: string;
      catNumber: number;
      /** Ask price from the link or ask; null when not listed and no link. */
      askSats: number | null;
      /** Seller payout address from the link/ask; null when unknown. */
      sellerPaymentAddress: string | null;
    }
  /** cat21-ord doesn't know this cat number (never minted / bad number). */
  | { step: 'not-found' }
  /** cat21-ord could not be read, or the network has none: whether the cat exists is unknown. */
  | { step: 'error' };

interface UseCat21BuyTargetResult {
  view: Cat21BuyTargetView;
  /** Resolve the target for a parsed discovery input. */
  resolve(target: ParsedBuyTarget): void;
  reset(): void;
}

export function useCat21BuyTarget(): UseCat21BuyTargetResult {
  const [view, setView] = useState<Cat21BuyTargetView>({ step: 'idle' });
  const network = useCurrentNetwork().chain.bitcoin.bitcoinNetwork;

  const lastLookup = useRef(0);

  const reset = useCallback(() => {
    lastLookup.current += 1;
    setView({ step: 'idle' });
  }, []);

  const resolve = useCallback(
    (target: ParsedBuyTarget) => {
      const lookup = ++lastLookup.current;
      function answer(view: Cat21BuyTargetView) {
        if (lookup === lastLookup.current) setView(view);
      }
      if (target.catNumber == null) {
        setView({ step: 'idle' });
        return;
      }
      const { catNumber, askSats: linkAskSats, sellerPaymentAddress: linkPayTo } = target;
      setView({ step: 'loading' });
      void (async () => {
        let catId: string;
        let resolvedNumber: number;
        try {
          const cat = await findCatByNumber(getCat21OrdApiClient(), catNumber);
          if (cat === null) {
            answer({ step: 'not-found' });
            return;
          }
          catId = cat.catId;
          resolvedNumber = cat.number;
        } catch {
          answer({ step: 'error' });
          return;
        }

        // The orderbook ask is best-effort context (ask + payTo). A
        // missing ask is not an error: the buyer may be bidding off
        // a shared link, or bidding unsolicited.
        let orderbookAskSats: number | null = null;
        let askPayTo: string | null = null;
        const ask = await fetchCat21AskForCat({ catNumber: resolvedNumber, network });
        if (ask.ok && ask.value) {
          orderbookAskSats = ask.value.askSats;
          askPayTo = ask.value.payTo;
        }

        answer({
          step: 'ready',
          catId,
          catNumber: resolvedNumber,
          askSats: linkAskSats ?? orderbookAskSats,
          sellerPaymentAddress: linkPayTo ?? askPayTo,
        });
      })();
    },
    [network]
  );

  return { view, resolve, reset };
}
