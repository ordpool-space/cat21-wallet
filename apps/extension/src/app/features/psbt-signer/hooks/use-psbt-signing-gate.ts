import { useCallback } from 'react';

import type * as btc from '@scure/btc-signer';

import {
  getPsbtTxInputs,
  getPsbtTxOutputs,
  makeNativeSegwitAddressIndexDerivationPath,
  makeTaprootAddressIndexDerivationPath,
} from '@leather.io/bitcoin';

import type { BitcoinInputSigningConfig } from '@shared/crypto/bitcoin/signer-config';

import { assertSigningOwnWallet } from '@app/common/assert-signing-own-wallet';
import { useSignedFor } from '@app/common/made-for';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { noteSigning } from '@app/store/unlock-id';

import { assertCoinsApproved } from '../coin-on-network';
import { refusalOfExistingSignatures } from '../existing-signature';
import { type SigningRequest, planPsbtSigning } from '../psbt-signing-plan';
import type { CoinOnNetwork, RequestApproval } from '../psbt-signing.types';
import { RequestClosedError } from '../request-closed-error';
import { useOwnPublicKeys } from './use-own-public-keys';
import { useSigningNetwork } from './use-signing-network';

const makeDerivationPath = {
  segwit: makeNativeSegwitAddressIndexDerivationPath,
  taproot: makeTaprootAddressIndexDerivationPath,
};

interface PassSigningGateArgs {
  tx: btc.Transaction;
  request: SigningRequest;
  allowedSighash: number[] | undefined;
  approval: RequestApproval;
}

interface PassedSigningGate {
  /** The inputs that still need our signature, and no other. */
  signingConfig: BitcoinInputSigningConfig[];
  /** What the network just said about each coin, for the check of the signatures. */
  coins: ReadonlyMap<string, CoinOnNetwork>;
}

/**
 * What every signature a site asks for passes right before it is made, in the
 * software and the Ledger path alike: the inputs to sign are worked out from
 * the PSBT again, every coin the request spends has to be one the dialog
 * showed and is read afresh from the network, the window's wallet is still the
 * stored one, on the account and the network that are set where the request
 * names none, and the dialog is still open after these reads. Throws the
 * sentence that says why nothing is signed.
 */
export function usePsbtSigningGate() {
  const { accountIndex } = useCurrentAccountId();
  const network = useSigningNetwork();
  const signedFor = useSignedFor();
  const { segwit, taproot } = useOwnPublicKeys();

  return useCallback(
    async ({
      tx,
      request,
      allowedSighash,
      approval,
    }: PassSigningGateArgs): Promise<PassedSigningGate> => {
      const keys = { segwit, taproot };
      const plan = planPsbtSigning(
        getPsbtTxInputs(tx),
        getPsbtTxOutputs(tx),
        keys,
        request,
        allowedSighash
      );
      if (plan.refusal) throw new Error(plan.refusal);
      async function readApproved() {
        const { coins, isOpen, wait } = approval;
        try {
          return await assertCoinsApproved(plan, coins, network, wait?.signal);
        } catch (e) {
          // Cancel ended the read, so its result says nothing about the coins.
          if (wait && !isOpen()) throw new RequestClosedError();
          throw e;
        }
      }
      const coins = await readApproved();
      await assertSigningOwnWallet(signedFor);
      if (!approval.isOpen()) throw new RequestClosedError();
      approval.wait?.over();
      const refusal = refusalOfExistingSignatures(tx, plan.signedBefore, keys);
      if (refusal) throw new Error(refusal);
      // What the person approves here is sent only within this unlock, also when
      // the request came with every signature of ours.
      noteSigning(tx.toPSBT(), signedFor);
      const signingConfig = plan.targets.map(({ position, key }) => ({
        index: position,
        derivationPath: makeDerivationPath[key]({
          network: network.mode,
          accountIndex,
          changeIndex: 0,
          addressIndex: 0,
        }),
      }));
      return { signingConfig, coins };
    },
    [accountIndex, network, segwit, signedFor, taproot]
  );
}
