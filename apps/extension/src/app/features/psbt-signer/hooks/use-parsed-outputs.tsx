import { useMemo } from 'react';

import type { TransactionOutput } from '@scure/btc-signer/psbt';

import { getAddressFromOutScript, getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';
import type { NetworkConfiguration } from '@leather.io/models';
import { isDefined, isUndefined } from '@leather.io/utils';

import { logger } from '@shared/logger';

import { useCurrentAccountNativeSegwitIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';

export interface PsbtOutput {
  address: string | null;
  toSign: boolean;
  // HACK -- Cat21: a bigint, which keeps every digit of the amount. Upstream:
  // value: number;
  value: bigint;
}

interface UseParsedOutputsArgs {
  outputs: TransactionOutput[];
  network: NetworkConfiguration;
}
export function useParsedOutputs({ outputs, network }: UseParsedOutputsArgs) {
  const bitcoinAddressNativeSegwit = useCurrentAccountNativeSegwitIndexZeroPayer().address;
  const { address: bitcoinAddressTaproot } = useCurrentAccountTaprootIndexZeroPayer();
  const bitcoinNetwork = getBtcSignerLibNetworkConfigByMode(network.chain.bitcoin.mode);

  return useMemo(
    () =>
      outputs
        .map(output => {
          if (isUndefined(output.script)) {
            logger.error('Output has no script');
            return;
          }
          const outputAddress = getAddressFromOutScript(output.script, bitcoinNetwork);

          const isCurrentAddress =
            outputAddress === bitcoinAddressNativeSegwit || outputAddress === bitcoinAddressTaproot;

          return {
            address: outputAddress,
            toSign: isCurrentAddress,
            // HACK -- Cat21: every digit of the amount. Upstream: value: Number(output.amount),
            value: output.amount ?? 0n,
          };
        })
        .filter(isDefined),
    [bitcoinAddressNativeSegwit, bitcoinAddressTaproot, bitcoinNetwork, outputs]
  );
}
