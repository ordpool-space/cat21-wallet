import { useMemo } from 'react';

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';

import {
  compileWshDescriptor,
  getAddressFromOutScript,
  getBtcSignerLibNetworkConfigByMode,
  getDescriptorInputsWithDisallowedSighash,
  getDescriptorMatchingInputIndexes,
  getPsbtTxInputs,
  getPsbtTxOutputs,
} from '@leather.io/bitcoin';
import type { Money } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { getBitcoinInputValue } from '@shared/crypto/bitcoin/bitcoin.utils';

import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { readSpentCoin } from '../psbt-signing-plan';

interface DescriptorPsbtDestination {
  address: string | null;
  value: Money;
}

export interface DescriptorPsbtDetails {
  policyAddress: string;
  destinations: DescriptorPsbtDestination[];
  amountLeavingPolicy: Money;
  fee: Money;
  hasDisallowedSighash: boolean;
  // HACK -- Cat21: the inputs the descriptor signs (the policy's), for the dialog's per-input names.
  signedInputIndexes: number[];
}

// Derives an honest, descriptor-aware view of the PSBT: the policy (P2WSH)
// address being spent from, the amount leaving the policy (policy inputs minus
// change back to the policy), every non-change destination, and the true miner
// fee (all inputs minus all outputs). Returns null if it can't be parsed (e.g.
// no descriptor), so the approval screen can fall back to a raw warning rather
// than misleading numbers.
export function useDescriptorPsbtDetails(
  psbtHex: string,
  descriptor: string
): DescriptorPsbtDetails | null {
  const network = useCurrentNetwork();

  return useMemo(() => {
    try {
      const bitcoinNetwork = getBtcSignerLibNetworkConfigByMode(network.chain.bitcoin.mode);
      const { scriptPubKey } = compileWshDescriptor(descriptor);
      const policyAddress = getAddressFromOutScript(scriptPubKey, bitcoinNetwork);
      if (!policyAddress) return null;

      const tx = btc.Transaction.fromPSBT(hexToBytes(psbtHex));
      const matchedIndexes = getDescriptorMatchingInputIndexes(tx, scriptPubKey);
      const hasDisallowedSighash =
        getDescriptorInputsWithDisallowedSighash(tx, matchedIndexes).length > 0;

      /* HACK -- Cat21: every coin of the policy leaves it, also one the request describes by its
         parent transaction only, which `getDescriptorMatchingInputIndexes` does not find. Such a
         coin counts only when that transaction is the one its input names. The amounts are
         added up as bigints, so they keep every digit. Upstream:
      let policyInputTotal = 0;
      let allInputsTotal = 0;
      for (let index = 0; index < tx.inputsLength; index++) {
        const value = getBitcoinInputValue(tx.getInput(index));
        allInputsTotal += value;
        if (matchedIndexes.includes(index)) policyInputTotal += value;
      }
      */
      const inputs = getPsbtTxInputs(tx);
      const allInputsTotal = inputs.reduce(
        (total, input) => total + getBitcoinInputValue(input),
        0n
      );
      const policyScript = bytesToHex(scriptPubKey);
      const policyInputTotal = inputs.reduce((total, input) => {
        const read = readSpentCoin(input);
        if (!('coin' in read) || bytesToHex(read.coin.script) !== policyScript) return total;
        return total + read.coin.amount;
      }, 0n);

      const outputs = getPsbtTxOutputs(tx).map(output => ({
        address: output.script ? getAddressFromOutScript(output.script, bitcoinNetwork) : null,
        value: output.amount ?? 0n,
      }));
      const allOutputsTotal = outputs.reduce((total, output) => total + output.value, 0n);
      const changeTotal = outputs
        .filter(output => output.address === policyAddress)
        .reduce((total, output) => total + output.value, 0n);

      return {
        policyAddress,
        destinations: outputs
          .filter(output => output.address !== policyAddress)
          .map(output => ({ address: output.address, value: createMoney(output.value, 'BTC') })),
        amountLeavingPolicy: createMoney(
          policyInputTotal > changeTotal ? policyInputTotal - changeTotal : 0n,
          'BTC'
        ),
        fee: createMoney(
          allInputsTotal > allOutputsTotal ? allInputsTotal - allOutputsTotal : 0n,
          'BTC'
        ),
        hasDisallowedSighash,
        // HACK -- Cat21: the inputs the descriptor signs.
        signedInputIndexes: matchedIndexes,
      };
    } catch {
      return null;
    }
  }, [descriptor, network, psbtHex]);
}
