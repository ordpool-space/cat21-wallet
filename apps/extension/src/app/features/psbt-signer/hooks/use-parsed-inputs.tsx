import { useMemo } from 'react';

import type { TransactionInput } from '@scure/btc-signer/psbt';
import { bytesToHex } from '@stacks/common';

import { getBitcoinInputAddress, getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';
import { isDefined, isUndefined } from '@leather.io/utils';

import { getBitcoinInputValue } from '@shared/crypto/bitcoin/bitcoin.utils';

import { useCurrentAccountNativeSegwitIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

export interface PsbtInput {
  address: string | null;
  index?: number;
  toSign: boolean;
  txid: string;
  // HACK -- Cat21: a bigint, which keeps every digit of the amount. Upstream:
  // value: number;
  value: bigint;
}

interface UseParsedInputsArgs {
  inputs: TransactionInput[];
  indexesToSign?: number[];
}
export function useParsedInputs({ inputs, indexesToSign }: UseParsedInputsArgs) {
  const network = useCurrentNetwork();
  const bitcoinNetwork = getBtcSignerLibNetworkConfigByMode(network.chain.bitcoin.mode);
  const bitcoinAddressNativeSegwit = useCurrentAccountNativeSegwitIndexZeroPayer().address;
  const { address: bitcoinAddressTaproot } = useCurrentAccountTaprootIndexZeroPayer();
  const signAll = isUndefined(indexesToSign);

  return useMemo(
    () =>
      inputs.map((input, i) => {
        const inputAddress = isDefined(input.index)
          ? getBitcoinInputAddress(input, bitcoinNetwork)
          : null;
        const isCurrentAddress =
          inputAddress === bitcoinAddressNativeSegwit || inputAddress === bitcoinAddressTaproot;
        // HACK -- Cat21: what others can change after signing is decided in `signature-scope.ts`.
        // Upstream marks an input as mutable here by its address and its sighash type.
        const toSignAll = isCurrentAddress && signAll;
        const toSignIndex = isCurrentAddress && !signAll && indexesToSign.includes(i);

        return {
          address: inputAddress,
          index: input.index,
          toSign: toSignAll || toSignIndex,
          txid: input.txid ? bytesToHex(input.txid) : '',
          // HACK -- Cat21: a bigint. Upstream:
          // value: isDefined(input.index) ? getBitcoinInputValue(input) : 0,
          value: isDefined(input.index) ? getBitcoinInputValue(input) : 0n,
        };
      }),
    [
      bitcoinAddressNativeSegwit,
      bitcoinAddressTaproot,
      bitcoinNetwork,
      indexesToSign,
      inputs,
      signAll,
    ]
  );
}
