import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { useQuery } from '@tanstack/react-query';

import { readCoinsOnNetwork } from '../coin-on-network';
import type { CoinOnNetwork, SpentCoin } from '../psbt-signing.types';
import { useSigningNetwork } from './use-signing-network';

/** Starts with `cat21-ord-`, so the persisted query cache leaves it out: the key holds outpoints. */
const coinsOnNetworkQuery = 'cat21-ord-psbt-coins-on-network';

export interface CoinsOnNetwork {
  /** What the network says about a coin; `undefined` while it is read. */
  coinOf(outpoint: string): CoinOnNetwork | undefined;
  isReading: boolean;
  isReadingCoin(outpoint: string): boolean;
  /** Reads every coin of this request once more, also when it is called twice. */
  readAgain(): void;
  isReadingAgain: boolean;
}

/**
 * What the network's own bitcoin API says about each coin the request
 * spends, for the dialog. The signer reads the coins again itself.
 */
export function useCoinsOnNetwork(coins: SpentCoin[]): CoinsOnNetwork {
  const network = useSigningNetwork();
  // The key and the read share one form: a query key holds no bytes and no bigint.
  const described = coins.map(({ outpoint, txid, vout, script, amount, isProven }) => ({
    outpoint,
    txid,
    vout,
    script: bytesToHex(script),
    amount: amount.toString(),
    isProven,
  }));
  const { data, isFetching, refetch } = useQuery({
    queryKey: [coinsOnNetworkQuery, network, described],
    queryFn: () =>
      readCoinsOnNetwork(
        described.map(coin => ({
          ...coin,
          script: hexToBytes(coin.script),
          amount: BigInt(coin.amount),
        })),
        network
      ),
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
    isReadingCoin(outpoint) {
      return data === undefined && coins.some(coin => coin.outpoint === outpoint);
    },
    readAgain() {
      void refetch({ cancelRefetch: false });
    },
    isReadingAgain: data !== undefined && isFetching,
  };
}
