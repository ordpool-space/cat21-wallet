import { useQuery } from '@tanstack/react-query';

import { askStandingOf } from '@shared/cat21/send-messages';
import { signingFailure } from '@shared/cat21/send-refusals';
import { SIGNED_BEFORE } from '@shared/cat21/spent-coin-refusals';
import type { StandingAnswer } from '@shared/cat21/spent-outpoints';

import { useKeptFailures } from '@app/common/hooks/use-kept-failures';
import { useCurrentNetworkId } from '@app/store/networks/networks.selectors';

import {
  coinStandingCopy,
  nothingSpent,
  refusalOfSpent,
  tokenOfNotChecked,
} from '../coin-standing';

/** Starts with `cat21-ord-`, so the persisted query cache leaves it out: the key holds outpoints. */
const coinStandingQuery = 'cat21-ord-psbt-coin-standing';

interface CoinStandingView {
  isReading: boolean;
  /** Why the coins are not signed for, or null. */
  refusal: string | null;
  /** Whether reading again may lift the refusal: the wallet or the network did not answer. */
  canReadAgain: boolean;
  /** What the person should know before signing, or null. */
  note: string | null;
  /** Names the box to tick because nobody could tell whether a coin is spent, or null. */
  notCheckedToken: string | null;
  /** What is known about the coins, for the check after Confirm. */
  answer: StandingAnswer;
  readAgain(): void;
  isReadingAgain: boolean;
}

interface UseCoinStandingArgs {
  psbtHex: string;
  /** The coins the wallet is to sign for. */
  outpoints: string[];
  txid: string;
  /** Whether the wallet sends the transaction, and not the site. */
  willBroadcast: boolean;
}

/**
 * Whether the coins of a request are spent by another transaction, of whomever, or
 * were signed for one of this wallet that may still be sent. A coin signed before may be signed again
 * for a site, with a note; the wallet itself sends no second transaction with it before the
 * network has freed the coin, and then with the same note. Without an answer the refusal stays
 * while the question is asked again, until there is one. A coin without a note that the
 * network says nothing about takes a tick.
 */
export function useCoinStanding({
  psbtHex,
  outpoints,
  txid,
  willBroadcast,
}: UseCoinStandingArgs): CoinStandingView {
  const networkId = String(useCurrentNetworkId());
  const query = useQuery({
    queryKey: [coinStandingQuery, outpoints, txid, networkId],
    queryFn: () =>
      askStandingOf(info => chrome.runtime.connect(info), { outpoints, txid, networkId }),
    enabled: outpoints.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { data, isFetching, refetch } = query;
  const failure = useKeptFailures()([...outpoints, txid, networkId].join(), query);

  const isSignedBefore = data?.standing === 'signed-before';
  function refusalOfStanding(): string | null {
    if (failure) return signingFailure(failure);
    const spent = data ? refusalOfSpent(data) : null;
    return spent ?? (isSignedBefore && willBroadcast ? coinStandingCopy.maybeSpent : null);
  }

  const isNoted = data?.standing === 'freed' || (isSignedBefore && !willBroadcast);
  const unchecked = data?.unchecked ?? [];
  return {
    isReading: outpoints.length > 0 && data === undefined && !failure,
    refusal: refusalOfStanding(),
    canReadAgain: failure !== null,
    note: isNoted ? SIGNED_BEFORE : null,
    notCheckedToken: unchecked.length > 0 ? tokenOfNotChecked(psbtHex, unchecked) : null,
    answer: data ?? nothingSpent,
    readAgain() {
      void refetch({ cancelRefetch: false });
    },
    isReadingAgain: (data !== undefined || failure !== null) && isFetching,
  };
}
