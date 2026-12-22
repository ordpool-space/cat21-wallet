import { useCallback } from 'react';

import * as btc from '@scure/btc-signer';

import { getPsbtTxInputs } from '@leather.io/bitcoin';

import { assertCoinsFound } from '../coin-on-network';
import { readSpentCoin } from '../psbt-signing-plan';
import { useSigningNetwork } from './use-signing-network';

/**
 * For a transaction whose coins the wallet picked itself: throws unless the
 * network the request names has every one of them, with the script and amount
 * the PSBT gives and an address of that network.
 */
export function useAssertPickedCoinsOnNetwork() {
  const network = useSigningNetwork();
  return useCallback(
    async (psbt: Uint8Array) => {
      const coins = getPsbtTxInputs(btc.Transaction.fromPSBT(psbt)).map((input, position) => {
        const read = readSpentCoin(input, position);
        if ('refusal' in read) throw new Error(read.refusal);
        return read.coin;
      });
      await assertCoinsFound(coins, network);
    },
    [network]
  );
}
