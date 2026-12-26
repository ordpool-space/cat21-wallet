import { useQueries, useQueryClient } from '@tanstack/react-query';

import type { OwnedUtxo } from '@leather.io/models';

import type { HeldAs } from '@shared/cat21/spent-outpoints';

import { useKeptFailures } from '@app/common/hooks/use-kept-failures';
import {
  type CoinSetState,
  useCurrentNativeSegwitUtxos,
} from '@app/query/bitcoin/utxos/utxos.hooks';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { classifyOutpointAt } from './classify-coin';
import { contentIndexEndpoints } from './content-index-endpoints';
import {
  coinOutpoint,
  coinVerdict,
  isTaprootAddress,
  planPlainSendCoins,
  signedInputContent,
  spendableSats,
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

/** A coin the query list does not hold has not been scanned: never clean. */
const notScanned = 'This coin was not scanned.';

interface CoinScans {
  scanOf(outpoint: string): CoinScan;
  /**
   * "Retry": scans every coin whose content is not known, or known in part only,
   * from the start. Such a coin counts as scanning again on every part of the
   * screen, so whatever waits for the scans (each button of a send, Confirm of
   * signPsbt) waits for these.
   */
  retryUnknown(): void;
  /** Scans the same coins again by itself; they stay named with their reason. */
  scanUnknownAgain(): Promise<unknown>;
  /** Whether a repeat of `scanUnknownAgain` runs. */
  isScanningAgain: boolean;
}

/**
 * One scan per outpoint against the network's content indexes, cached per
 * outpoint: what sits on a confirmed output does not change, so an answer
 * stays valid (`staleTime: Infinity`). A failed scan is not cached as an
 * answer; it stays failed, also while it runs again by itself, until a scan
 * answers or Retry starts it anew. Nothing is fetched without endpoints.
 */
function useCoinScans(outpoints: string[], endpoints: ContentIndexEndpoints | null): CoinScans {
  const queryClient = useQueryClient();
  const queries = outpoints.map(outpoint => ({
    queryKey: [coinContentQuery, endpoints, outpoint],
    // The signal takes the coin out of the line of checks when no screen
    // shows it any more: the send is left, the account or the coin set changed.
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      endpoints
        ? classifyOutpointAt(outpoint, endpoints, { signal })
        : Promise.reject(new Error('This network has no content index.')),
    enabled: endpoints != null,
    staleTime: Infinity,
    retry: false,
    // A failed scan is not fetched again when another part of the screen
    // mounts: that refetch turns the coin back to "scanning", which unmounts
    // and remounts the parts that wait on settled coins (send max), whose new
    // observer would refetch again, without end. `scanUnknownAgain` is the way.
    retryOnMount: false,
    // Nor on window focus or a reconnect: a coin with no answer counts as
    // stale whatever its staleTime, so either would scan every failed coin
    // again. A scan runs once per coin, then only on Retry, in a window that
    // is held (`useReadAgainWhileHeld`) or for a coin new to the set.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  }));
  const results = useQueries({ queries });
  const failureOf = useKeptFailures();
  const scans = results.map((result, index): CoinScan => {
    const failure = failureOf(outpoints[index], result);
    if (failure) return { state: 'failed', reason: failure.message };
    if (result.isSuccess) return { state: 'scanned', classification: result.data };
    return { state: 'scanning' };
  });
  function isUnknown(index: number) {
    return coinVerdict(scans[index]).kind === 'unknown';
  }
  /** Something was found on the coin, and the rest of it was not checked. */
  function isKnownInPart(index: number) {
    const verdict = coinVerdict(scans[index]);
    return verdict.kind === 'assets' && verdict.assets.incomplete;
  }
  const unknown = results.filter((_, index) => isUnknown(index));
  return {
    scanOf: outpoint =>
      scans[outpoints.indexOf(outpoint)] ?? { state: 'failed', reason: notScanned },
    retryUnknown() {
      queries.forEach(({ queryKey }, index) => {
        if (isUnknown(index) || isKnownInPart(index)) {
          void queryClient.resetQueries({ queryKey, exact: true });
        }
      });
    },
    scanUnknownAgain: () =>
      Promise.all(unknown.map(result => result.refetch({ cancelRefetch: false }))),
    isScanningAgain: unknown.some(result => result.isFetching),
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
  /**
   * Whether coins that could pay for a send are read again. Their status is
   * `checking` then, and no new transaction is made from them.
   */
  isReadAgain: boolean;
  /** Reads the payment coin set afresh. */
  refetchCoins(): Promise<void>;
  /**
   * The payment coin set and the coins whose content is not known, for a send
   * these coins do not cover yet.
   */
  readAgain(): Promise<unknown>;
  /** Whether a transaction of this wallet holds coins that would pay otherwise. */
  held: HeldAs | null;
  /** Those coins. */
  heldCoins: OwnedUtxo[];
  /** Why the payment coin set is not known, while it is not. */
  coinsUnknown: Extract<CoinSetState, { state: 'unknown' }> | null;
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
  const {
    coinState,
    utxos,
    isReading: isReadingCoins,
    refetchUtxos,
    readAgain,
  } = useCurrentNativeSegwitUtxos();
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
  // The buttons that choose the coins of a send wait for the status, so this is
  // the one place that turns them off while something is read again. The review
  // page holds a signed transaction and looks at the status only when its fee is
  // too old and the send is calculated again. Coins that pay for nothing have no
  // button on, and the screen keeps saying why.
  const isReadAgain =
    plan.status === 'ready' &&
    spendableSats(plan) > 0 &&
    (scans.isScanningAgain || (utxos.unchecked.length > 0 && isReadingCoins));
  return {
    ...plan,
    status: isReadAgain ? 'checking' : plan.status,
    isReadAgain,
    // Retry scans the coins whose content is not fully known again, and reads the
    // coin set again when the cat probe could not check a coin.
    retryScans() {
      scans.retryUnknown();
      if (utxos.unchecked.length > 0) void refetchUtxos();
    },
    refetchCoins: refetchUtxos,
    readAgain: () => Promise.all([readAgain(), scans.scanUnknownAgain()]),
    held: utxos.held ?? null,
    heldCoins: (utxos.heldCoins ?? []).filter(coin => !isTaprootAddress(coin.address)),
    coinsUnknown: coinState.state === 'unknown' ? coinState : null,
  };
}

export interface SignedInputContents {
  contentOf(outpoint: string): SignedInputContent;
  retryScans(): void;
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
    retryScans: scans.retryUnknown,
  };
}
