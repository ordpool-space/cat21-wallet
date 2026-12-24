import { useQuery } from '@tanstack/react-query';

import { askStandingOf } from '@shared/cat21/send-messages';
import { signingFailure } from '@shared/cat21/send-refusals';

/** Starts with `cat21-ord-`, so the persisted query cache leaves it out: the key holds outpoints. */
const coinStandingQuery = 'cat21-ord-psbt-coin-standing';

const coinStandingCopy = {
  spent:
    'This coin is used by a transaction that is still waiting for a block, so nothing was signed. Try again once it is confirmed.',
  maybeSpent:
    'This coin may already be used by an earlier transaction, so nothing was signed. Try again in about 10 minutes.',
  signedBefore:
    'This wallet already signed another transaction with this coin. Only one of the two can go through.',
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
 * network has freed the coin, and then with the same note.
 */
export function useCoinStanding({
  outpoints,
  txid,
  willBroadcast,
}: UseCoinStandingArgs): CoinStandingView {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [coinStandingQuery, outpoints, txid],
    queryFn: () => askStandingOf(info => chrome.runtime.connect(info), outpoints, txid),
    enabled: outpoints.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  function refusalOfStanding(): string | null {
    if (error) return signingFailure(error);
    if (data === 'spent') return coinStandingCopy.spent;
    return data === 'signed-before' && willBroadcast ? coinStandingCopy.maybeSpent : null;
  }

  const isSignedBefore = data === 'freed' || (data === 'signed-before' && !willBroadcast);
  return {
    isReading: outpoints.length > 0 && data === undefined && !error,
    refusal: refusalOfStanding(),
    canReadAgain: error !== null,
    note: isSignedBefore ? coinStandingCopy.signedBefore : null,
    readAgain() {
      void refetch({ cancelRefetch: false });
    },
    isReadingAgain: (data !== undefined || error !== null) && isFetching,
  };
}
