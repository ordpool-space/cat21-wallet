/**
 * Path 2 glue: publish the just-confirmed sell intent to the orderbook.
 *
 * Runs AFTER `Cat21RpcService.createAsk` succeeded, i.e. the
 * wallet's own gate already verified ownership via cat21-ord and the
 * user clicked through the sell form. The publish itself is
 * `askPublisher` (`cat21-deps-io.ts`), the one pipeline
 * `cat21_create_ask` over MCP uses too; this hook adds the steps it
 * reports (`resolving`, `signing-session`, `posting`) and the outcome
 * (`success | error`) for the confirm page to render.
 */
import { useRef, useState } from 'react';

import { getCat21OrdApiClient } from '@leather.io/services';

import {
  Cat21AskPublishError,
  Cat21OrderbookPublishState,
} from '@app/common/cat21-orderbook/cat21-orderbook.types';
import { mayHaveReachedOrderbook } from '@app/common/cat21-orderbook/unanswered-by-orderbook';
import { useCat21SessionSigner } from '@app/common/cat21-orderbook/use-cat21-session-signer';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';
import { askPublisher } from '@background/cat21/cat21-deps-io';

import { publishFailureOf, toAskNetwork } from './publish-to-orderbook.helper';

interface PublishToOrderbookArgs {
  /** The headline cat's id, its mint txid (from the confirmed intent). */
  catId: string;
  askSats: number;
  /** Seller's chosen payout address (from the confirmed intent). */
  paymentAddress: string;
  /** Cat UTXO, ownership-checked by the RPC gate that just ran. */
  sellerUtxo: { txid: string; vout: number };
}

interface UsePublishToOrderbookResult {
  state: Cat21OrderbookPublishState;
  /** Kick off the publish pipeline. No-op while already running. */
  publish(args: PublishToOrderbookArgs): void;
}

export function usePublishToOrderbook(): UsePublishToOrderbookResult {
  const [state, setState] = useState<Cat21OrderbookPublishState>({ step: 'idle' });
  const runningRef = useRef(false);

  const { ordinalsAddress, signBip322 } = useCat21SessionSigner();
  const network = useCurrentNetwork();

  function publish(args: PublishToOrderbookArgs) {
    if (runningRef.current) return;
    runningRef.current = true;

    const publishAsk = askPublisher({
      ord: getCat21OrdApiClient(),
      signBip322,
      onStep: step => setState({ step }),
    });

    void (async () => {
      try {
        const { catNumber } = await publishAsk({
          network: toAskNetwork(network.chain.bitcoin.mode),
          catId: args.catId,
          sellerUtxo: args.sellerUtxo,
          priceSats: args.askSats,
          paymentAddress: args.paymentAddress,
          ordinalsAddress,
        });
        setState({ step: 'success', catNumber });
      } catch (err) {
        setState({
          step: 'error',
          error: publishFailureOf(err),
          // Any other error came before the ask was sent.
          mayBeListed: err instanceof Cat21AskPublishError && mayHaveReachedOrderbook(err.message),
        });
      } finally {
        runningRef.current = false;
      }
    })();
  }

  return { state, publish };
}
