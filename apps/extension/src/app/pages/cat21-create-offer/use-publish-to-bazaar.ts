/**
 * Path 2 glue: publish the just-confirmed sell intent to the Bazaar.
 *
 * Runs AFTER `Cat21RpcService.createOffer` succeeded, i.e. the
 * wallet's own gate already verified ownership via cat21-ord and the
 * user clicked through the sell form. The publish itself is
 * `listingPublisher` (`cat21-deps-io.ts`), the one pipeline
 * `cat21_create_offer` over MCP uses too; this hook adds the steps it
 * reports (`resolving`, `signing-session`, `posting`) and the outcome
 * (`success | error`) for the confirm page to render.
 */
import { useRef, useState } from 'react';

import { getCat21OrdApiClient } from '@leather.io/services';

import { Cat21BazaarPublishState } from '@app/common/cat21-bazaar/cat21-bazaar.types';
import { useCat21SessionSigner } from '@app/common/cat21-bazaar/use-cat21-session-signer';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';
import { listingPublisher } from '@background/cat21/cat21-deps-io';

import { publishFailureOf, toListingNetwork } from './publish-to-bazaar.helper';

interface PublishToBazaarArgs {
  /** Inscription id of the headline cat (from the confirmed intent). */
  catId: string;
  askSats: number;
  /** Seller's chosen payout address (from the confirmed intent). */
  paymentAddress: string;
  /** Cat UTXO, ownership-checked by the RPC gate that just ran. */
  sellerUtxo: { txid: string; vout: number };
}

interface UsePublishToBazaarResult {
  state: Cat21BazaarPublishState;
  /** Kick off the publish pipeline. No-op while already running. */
  publish(args: PublishToBazaarArgs): void;
}

export function usePublishToBazaar(): UsePublishToBazaarResult {
  const [state, setState] = useState<Cat21BazaarPublishState>({ step: 'idle' });
  const runningRef = useRef(false);

  const { ordinalsAddress, signBip322 } = useCat21SessionSigner();
  const network = useCurrentNetwork();

  function publish(args: PublishToBazaarArgs) {
    if (runningRef.current) return;
    runningRef.current = true;

    const publishListing = listingPublisher({
      ord: getCat21OrdApiClient(),
      signBip322,
      onStep: step => setState({ step }),
    });

    void (async () => {
      try {
        const { catNumber } = await publishListing({
          network: toListingNetwork(network.chain.bitcoin.mode),
          catId: args.catId,
          sellerUtxo: args.sellerUtxo,
          priceSats: args.askSats,
          paymentAddress: args.paymentAddress,
          ordinalsAddress,
        });
        setState({ step: 'success', catNumber });
      } catch (err) {
        setState({ step: 'error', error: publishFailureOf(err) });
      } finally {
        runningRef.current = false;
      }
    })();
  }

  return { state, publish };
}
