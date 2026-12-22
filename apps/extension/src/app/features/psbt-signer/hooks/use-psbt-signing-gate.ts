import { useCallback } from 'react';

import type { TransactionInput } from '@scure/btc-signer/psbt';

import {
  makeNativeSegwitAddressIndexDerivationPath,
  makeTaprootAddressIndexDerivationPath,
} from '@leather.io/bitcoin';

import type { BitcoinInputSigningConfig } from '@shared/crypto/bitcoin/signer-config';

import { useCurrentAccountId } from '@app/store/accounts/account';

import { assertCoinsApproved } from '../coin-on-network';
import { type SigningRequest, planPsbtSigning } from '../psbt-signing-plan';
import type { ApprovedCoin } from '../psbt-signing.types';
import { useOwnPublicKeys } from './use-own-public-keys';
import { useSigningNetwork } from './use-signing-network';

const makeDerivationPath = {
  segwit: makeNativeSegwitAddressIndexDerivationPath,
  taproot: makeTaprootAddressIndexDerivationPath,
};

/**
 * What every signature a site asks for passes right before it is made, in the
 * software and the Ledger path alike: the inputs to sign are worked out from
 * the PSBT again, each has to be a coin the person approved, and each coin is
 * read afresh from the network. Answers the signing config of exactly those
 * inputs, or throws the sentence that says why nothing is signed.
 */
export function usePsbtSigningGate() {
  const { accountIndex } = useCurrentAccountId();
  const network = useSigningNetwork();
  const { segwit, taproot } = useOwnPublicKeys();

  return useCallback(
    async (
      inputs: TransactionInput[],
      request: SigningRequest,
      approvedCoins: ApprovedCoin[]
    ): Promise<BitcoinInputSigningConfig[]> => {
      const plan = planPsbtSigning(inputs, { segwit, taproot }, request);
      if (plan.refusal) throw new Error(plan.refusal);
      await assertCoinsApproved(plan.targets, approvedCoins, network);
      return plan.targets.map(({ position, key }) => ({
        index: position,
        derivationPath: makeDerivationPath[key]({
          network: network.mode,
          accountIndex,
          changeIndex: 0,
          addressIndex: 0,
        }),
      }));
    },
    [accountIndex, network, segwit, taproot]
  );
}
