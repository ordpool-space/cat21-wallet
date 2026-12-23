import { useQueries } from '@tanstack/react-query';

import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { classifyOutpointAt } from './classify-coin';
import { contentIndexEndpoints } from './content-index-endpoints';
import {
  coinOutpoint,
  isTaprootAddress,
  planPlainSendCoins,
  signedInputContent,
} from './plain-send-coins.model';
import type {
  CoinScan,
  ContentCheck,
  ContentIndexEndpoints,
  PlainSendCoins,
  SignedInputContent,
} from './plain-send-coins.types';

/**
 * The query key's head. It starts with `cat21-ord-`, so the persisted query
 * cache leaves it out (`persistence.ts`): the key holds the account's
 * outpoints.
 */
const coinContentQuery = 'cat21-ord-coin-content';

/** An index that does not answer in this time has failed the scan, so no screen waits forever. */
const scanTimeoutMs = 60_000;

function endingInTime<T>(scan: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('The content index did not answer in time.')),
      scanTimeoutMs
    );
    void scan.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** A coin the query list does not hold has not been scanned: never clean. */
const notScanned = 'This coin was not scanned.';

interface CoinScans {
  scanOf(outpoint: string): CoinScan;
  /** Scans every coin whose scan failed once more. */
  retryFailed(): void;
  isRetrying: boolean;
}

/**
 * One scan per outpoint against the network's content indexes, cached per
 * outpoint: what sits on a confirmed output does not change, so an answer
 * stays valid (`staleTime: Infinity`). A failed scan is not cached as an
 * answer; it stays failed until `retryFailed`. Nothing is fetched without
 * endpoints.
 */
function useCoinScans(outpoints: string[], endpoints: ContentIndexEndpoints | null): CoinScans {
  const results = useQueries({
    queries: outpoints.map(outpoint => ({
      queryKey: [coinContentQuery, endpoints, outpoint],
      queryFn: () =>
        endpoints
          ? endingInTime(classifyOutpointAt(outpoint, endpoints))
          : Promise.reject(new Error('This network has no content index.')),
      enabled: endpoints != null,
      staleTime: Infinity,
      retry: false,
      // A failed scan is not fetched again when another part of the screen
      // mounts: that refetch turns the coin back to "scanning", which unmounts
      // and remounts the parts that wait on settled coins (send max), whose new
      // observer would refetch again, without end. `retryFailed` is the way.
      retryOnMount: false,
      // Nor on window focus or a reconnect: a coin with no answer counts as
      // stale whatever its staleTime, so either would scan every failed coin
      // again. A scan runs once per coin, then only on Retry or for a coin new
      // to the set.
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    })),
  });
  return {
    scanOf(outpoint) {
      const result = results[outpoints.indexOf(outpoint)];
      if (result == null) return { state: 'failed', reason: notScanned };
      if (result.isSuccess) return { state: 'scanned', classification: result.data };
      if (result.isError) return { state: 'failed', reason: result.error.message };
      return { state: 'scanning' };
    },
    retryFailed() {
      for (const result of results) if (result.isError) void result.refetch();
    },
    isRetrying: results.some(result => result.isError && result.isFetching),
  };
}

function useContentCheck(): {
  contentCheck: ContentCheck;
  endpoints: ContentIndexEndpoints | null;
} {
  const network = useCurrentNetwork();
  const endpoints = contentIndexEndpoints(network.chain.bitcoin.mode);
  return { contentCheck: endpoints ? 'checked' : 'not-checkable', endpoints };
}

export interface PlainSendCoinsView extends PlainSendCoins {
  retryScans(): void;
  isRetrying: boolean;
  /** Reads the payment coin set afresh. */
  refetchCoins(): Promise<void>;
}

/**
 * The one source of coins for a plain BTC send: the send form, send max, the
 * fee list and loader, the custom fee, the spend validation and the dApp
 * `sendTransfer` all read `spendable` from here (`planPlainSendCoins`). The
 * coins are the payment descriptor's (native segwit); the ordinals address is
 * never a source.
 */
export function usePlainSendCoins(): PlainSendCoinsView {
  const { contentCheck, endpoints } = useContentCheck();
  const { coinState, utxos, refetchUtxos } = useCurrentNativeSegwitUtxos();
  const coins = utxos.available;
  const outpoints = coins.filter(coin => !isTaprootAddress(coin.address)).map(coinOutpoint);
  const scans = useCoinScans(outpoints, endpoints);
  const plan = planPlainSendCoins({
    coinSet: coinState.state,
    coins,
    unchecked: utxos.unchecked,
    contentCheck,
    scanOf(coin) {
      return scans.scanOf(coinOutpoint(coin));
    },
  });
  return {
    ...plan,
    // Retry scans the coins whose scan failed again, and reads the coin set
    // again when the cat probe could not check a coin.
    retryScans() {
      scans.retryFailed();
      if (utxos.unchecked.length > 0) void refetchUtxos();
    },
    isRetrying: scans.isRetrying,
    refetchCoins: refetchUtxos,
  };
}

export interface SignedInputContents {
  contentOf(outpoint: string): SignedInputContent;
  retryScans(): void;
  isRetrying: boolean;
}

/**
 * What each input a signPsbt request has the wallet sign carries, from the
 * same scan as the plain send. Names, never blocks.
 */
export function useSignedInputContents(outpoints: string[]): SignedInputContents {
  const { contentCheck, endpoints } = useContentCheck();
  const scans = useCoinScans(outpoints, endpoints);
  return {
    contentOf(outpoint) {
      return signedInputContent(contentCheck, scans.scanOf(outpoint));
    },
    retryScans: scans.retryFailed,
    isRetrying: scans.isRetrying,
  };
}
