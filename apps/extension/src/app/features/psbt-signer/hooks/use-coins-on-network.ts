import { bytesToHex } from '@noble/hashes/utils';
import { useQuery } from '@tanstack/react-query';

import { readCoinsOnNetwork } from '../coin-on-network';
import type { CoinOnNetwork, SigningTarget } from '../psbt-signing.types';
import { useSigningNetwork } from './use-signing-network';

/** Starts with `cat21-ord-`, so the persisted query cache leaves it out: the key holds outpoints. */
const coinsOnNetworkQuery = 'cat21-ord-psbt-coins-on-network';

export interface CoinsOnNetwork {
  /** What the network says about a coin; `undefined` while it is read. */
  coinOf(outpoint: string): CoinOnNetwork | undefined;
  isReading: boolean;
  readAgain(): void;
  isReadingAgain: boolean;
}

/**
 * What the network's own bitcoin API says about each coin the request has the
 * wallet sign, for the dialog. The signer reads the coins again itself.
 */
export function useCoinsOnNetwork(coins: SigningTarget[]): CoinsOnNetwork {
  const network = useSigningNetwork();
  const described = coins.map(
    ({ outpoint, script, amount }) => `${outpoint} ${bytesToHex(script)} ${amount}`
  );
  const { data, isFetching, refetch } = useQuery({
    // eslint-disable-next-line @tanstack/query/exhaustive-deps -- `described` is `coins` in a form a key can hold
    queryKey: [coinsOnNetworkQuery, network, described],
    queryFn: () => readCoinsOnNetwork(coins, network),
    enabled: coins.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return {
    coinOf(outpoint) {
      return data?.get(outpoint);
    },
    isReading: coins.length > 0 && data === undefined,
    readAgain() {
      void refetch();
    },
    isReadingAgain: data !== undefined && isFetching,
  };
}
