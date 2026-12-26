import { useQuery } from '@tanstack/react-query';

import { askStandingOf } from '@shared/cat21/send-messages';
import { signingFailure } from '@shared/cat21/send-refusals';
import { SIGNED_BEFORE } from '@shared/cat21/spent-coin-refusals';

import { useKeptFailures } from '@app/common/hooks/use-kept-failures';

/** Starts with `cat21-ord-`, so the persisted query cache leaves it out: the key holds outpoints. */
const coinStandingQuery = 'cat21-ord-psbt-coin-standing';

const coinStandingCopy = {
  spent:
    'This coin is used by a transaction that is still waiting for a block, so nothing was signed. Try again once it is confirmed.',
  maybeSpent:
    'This coin may already be used by an earlier transaction, so nothing was signed. Try again in about 10 minutes.',
};

interface CoinStandingView {
  isReading: boolean;
  /** Why the coins are not signed for, or null. */
  refusal: string | null;
  /** Whether reading again may lift the refusal: the wallet or the network did not answer. */
  canReadAgain: boolean;
  /** What the person should know before signing, or null. */
  note: string | null;
  readAgain(): void;
  isReadingAgain: boolean;
}

interface UseCoinStandingArgs {
  /** The coins the wallet is to sign for. */
  outpoints: string[];
  txid: string;
  /** Whether the wallet sends the transaction, and not the site. */
  willBroadcast: boolean;
}

/**
 * Whether the coins of a request are spent by another transaction of this wallet, or
 * were signed for one that may still be sent. A coin signed before may be signed again
 * for a site, with a note; the wallet itself sends no second transaction with it before the
 * network has freed the coin, and then with the same note. Without an answer the refusal stays
 * while the question is asked again, until there is one.
 */
export function useCoinStanding({
  outpoints,
  txid,
  willBroadcast,
}: UseCoinStandingArgs): CoinStandingView {
  const query = useQuery({
    queryKey: [coinStandingQuery, outpoints, txid],
    queryFn: () => askStandingOf(info => chrome.runtime.connect(info), outpoints, txid),
    enabled: outpoints.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { data, isFetching, refetch } = query;
  const failure = useKeptFailures()([...outpoints, txid].join(), query);

  function refusalOfStanding(): string | null {
    if (failure) return signingFailure(failure);
    if (data === 'spent') return coinStandingCopy.spent;
    return data === 'signed-before' && willBroadcast ? coinStandingCopy.maybeSpent : null;
  }

  const isSignedBefore = data === 'freed' || (data === 'signed-before' && !willBroadcast);
  return {
    isReading: outpoints.length > 0 && data === undefined && !failure,
    refusal: refusalOfStanding(),
    canReadAgain: failure !== null,
    note: isSignedBefore ? SIGNED_BEFORE : null,
    readAgain() {
      void refetch({ cancelRefetch: false });
    },
    isReadingAgain: (data !== undefined || failure !== null) && isFetching,
  };
}
