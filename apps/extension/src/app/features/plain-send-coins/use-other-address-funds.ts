import { useCallback } from 'react';

import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { OwnedUtxo } from '@leather.io/models';
import { getOrdpoolFeeRatesClient } from '@leather.io/services';

import type { OtherAddressFunds } from '@shared/cat21/other-address-funds';

import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { contentIndexEndpoints } from './content-index-endpoints';
import { readOtherAddressFunds } from './other-address-sats';
import { coinContentScan } from './use-plain-send-coins';

type ReadFunds = (coins: OwnedUtxo[], paymentAddress: string) => Promise<OtherAddressFunds | null>;

/**
 * `readOtherAddressFunds` over the scans the send form keeps: the dialog's line and
 * a refusal of the popup read the sats at other addresses through it, a few
 * coins at a time and for a limited time.
 */
export function useReadOtherAddressFunds(): ReadFunds {
  const queryClient = useQueryClient();
  const mode = useCurrentNetwork().chain.bitcoin.mode;
  return useCallback(
    (coins, paymentAddress) => {
      const indexes = contentIndexEndpoints(mode);
      return readOtherAddressFunds({
        coins,
        paymentAddress,
        contentCheck: indexes ? 'checked' : 'not-checkable',
        classify: outpoint => queryClient.fetchQuery(coinContentScan(indexes, outpoint)),
        feeRates: () => getOrdpoolFeeRatesClient().fetchBitcoinFeeRates(),
      });
    },
    [queryClient, mode]
  );
}

interface UseOtherAddressFundsArgs {
  /** The free coins at other addresses of the account. */
  coins: OwnedUtxo[];
  paymentAddress: string;
  /** Whether they are scanned: only when the payment address does not cover the action. */
  enabled: boolean;
}

/**
 * What the dialog says about sats at other addresses. Null when not `enabled`,
 * while they are read, when they could not be read in time, and when the send
 * form would send none of them. Read once per coin set and dialog.
 */
export function useOtherAddressFunds({
  coins,
  paymentAddress,
  enabled,
}: UseOtherAddressFundsArgs): OtherAddressFunds | null {
  const read = useReadOtherAddressFunds();
  const mode = useCurrentNetwork().chain.bitcoin.mode;
  const isAsked = enabled && coins.length > 0;
  const { data } = useQuery({
    // The head keeps the outpoints out of the persisted query cache (`persistence.ts`).
    queryKey: ['cat21-ord-other-address-funds', mode, paymentAddress, coins],
    queryFn: () => read(coins, paymentAddress),
    enabled: isAsked,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return isAsked ? (data ?? null) : null;
}
